import { z } from 'zod';
import { ArchiveHttpClient, type HttpResult } from './http.js';
import { extractContent, makeDiff } from './content.js';

function validUrl(value:string, pattern=false):boolean {
 if(/[\s\u0000-\u001f\u007f]/.test(value))return false;
 try {
  const candidate=value.includes('://') ? value : (pattern ? `https://${value}` : value);
  const url=new URL(candidate);
  return ['http:','https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password && (pattern || !value.includes('*'));
 }catch{return false;}
}
const originalUrl=z.string().min(1).max(4096).refine(v=>validUrl(v),'Use an absolute HTTP(S) URL without credentials or wildcards.');
const patternUrl=z.string().min(1).max(4096).refine(v=>validUrl(v,true),'Use an HTTP(S) URL or host pattern without credentials.');
function validTimestamp(value:string):boolean {
 if(!/^\d{14}$/.test(value))return false;
 const iso=`${value.slice(0,4)}-${value.slice(4,6)}-${value.slice(6,8)}T${value.slice(8,10)}:${value.slice(10,12)}:${value.slice(12,14)}.000Z`;
 const date=new Date(iso);
 return !Number.isNaN(date.valueOf()) && date.toISOString()===iso;
}
const timestamp=z.string().refine(validTimestamp,'Use a valid 14-digit UTC capture timestamp (YYYYMMDDhhmmss).');
function paddedDate(value:string){return value+'0101000000'.slice(Math.max(0,value.length-4));}
const partialDate=z.string().regex(/^(\d{4}|\d{6}|\d{8}|\d{10}|\d{12}|\d{14})$/).refine(v=>validTimestamp(paddedDate(v)),'Invalid CDX date.');
function normalizeDate(value:string):string {
 if(/^\d{14}$/.test(value) && validTimestamp(value))return value;
 if(/^\d{4}-\d{2}-\d{2}$/.test(value)) {
  const ts=value.replaceAll('-','')+'000000';if(validTimestamp(ts))return ts;
 }
 if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value)) {
  const ts=value.replace(/[-:TZ]/g,'').split('.')[0];if(validTimestamp(ts))return ts;
 }
 throw new Error('Use YYYY-MM-DD, a valid 14-digit timestamp, or an ISO UTC date ending in Z.');
}
const searchFields={
 url:patternUrl.describe('Original URL or CDX wildcard pattern such as example.com/* or *.example.com/.'),
 matchType:z.enum(['exact','prefix','host','domain']).optional(),
 from:partialDate.optional(),to:partialDate.optional(),
 filters:z.array(z.string().min(1).max(256).regex(/^!?=?(timestamp|original|mimetype|statuscode|digest|length|urlkey):[^\r\n]+$/)).max(10).default([]),
 collapse:z.enum(['digest','timestamp:4','timestamp:6','timestamp:8']).optional(),
 limit:z.number().int().min(1).max(1000).default(100),
 offset:z.number().int().min(0).max(100000).default(0)
};
function orderedRange(v:{from?:string;to?:string}) {return !v.from||!v.to||v.from.padEnd(14,'0')<=v.to.padEnd(14,'9');}
export const searchSchema=z.object(searchFields).strict().refine(orderedRange,'from must not be after to.');
export const historySchema=z.object({...searchFields,groupBy:z.enum(['year','month']).default('year')}).strict().refine(orderedRange,'from must not be after to.');
export const nearestSchema=z.object({url:originalUrl,date:z.string().max(30).refine(v=>{try{normalizeDate(v);return true;}catch{return false;}},'Invalid UTC date.')}).strict();
export const fetchSchema=z.object({url:originalUrl,timestamp,format:z.enum(['text','markdown']).default('markdown'),maxChars:z.number().int().min(100).max(100000).default(30000)}).strict();
export const diffSchema=z.object({url:originalUrl,fromTimestamp:timestamp,toTimestamp:timestamp,format:z.enum(['text','markdown']).default('text'),context:z.number().int().min(0).max(10).default(3),maxChars:z.number().int().min(100).max(100000).default(30000)}).strict();
export interface Capture {timestamp:string;original:string;mimetype:string;statuscode:string;digest:string;length:string;replayUrl:string}
const fields=['timestamp','original','mimetype','statuscode','digest','length'] as const;
function parseJson(body:string):unknown {try{return JSON.parse(body);}catch{throw new Error('Internet Archive returned invalid JSON. Try again later.');}}
function replayUrl(ts:string,url:string,raw=false){const original=new URL(url);original.hash='';return `https://web.archive.org/web/${ts}${raw?'id_':''}/${original.href}`;}
// A CDX row whose original URL carries credentials (the index holds rows like http://bob@example.com/)
// or is otherwise unusable is skipped and counted, so one odd capture can't fail the whole search.
function parseCdx(body:string):(Capture|null)[] {
 const data=parseJson(body);
 if(!Array.isArray(data))throw new Error('Invalid CDX response: expected an array.');
 if(!data.length)return [];
 const [header,...rows]=data;
 if(!Array.isArray(header)||!fields.every(f=>header.includes(f)))throw new Error('Invalid CDX response: missing columns.');
 return rows.map(row=>{
  if(!Array.isArray(row)||row.length!==header.length||!row.every(v=>typeof v==='string'))throw new Error('Invalid CDX capture row.');
  const record=Object.fromEntries(fields.map(f=>[f,row[header.indexOf(f)]])) as Omit<Capture,'replayUrl'>;
  if(!validTimestamp(record.timestamp))throw new Error('Invalid CDX timestamp.');
  if(!validUrl(record.original))return null;
  return {...record,replayUrl:replayUrl(record.timestamp,record.original)};
 });
}

export class ArchiveService {
 constructor(private readonly http:Pick<ArchiveHttpClient,'get'>=new ArchiveHttpClient()){}
 async search(input:unknown) {
  const args=searchSchema.parse(input);
  const url=new URL('https://web.archive.org/cdx/search/cdx');
  url.searchParams.set('url',args.url);url.searchParams.set('output','json');url.searchParams.set('fl',fields.join(','));
  url.searchParams.set('limit',String(args.limit+1));url.searchParams.set('offset',String(args.offset));
  for(const key of ['matchType','from','to','collapse'] as const)if(args[key])url.searchParams.set(key,args[key]!);
  for(const filter of args.filters)url.searchParams.append('filter',filter);
  const response=await this.http.get(url.href);const all=parseCdx(response.body);const page=all.slice(0,args.limit);const captures=page.filter((c):c is Capture=>c!==null);const skippedCount=page.length-captures.length;const hasMore=all.length>args.limit;
  return {url:args.url,captures,returnedCount:captures.length,...(skippedCount?{skippedCount,skippedNote:'Skipped captures whose archived URL has a username, password, or literal * in it, or is not an HTTP(S) URL. The Wayback Machine cannot replay those as normal pages.'}:{}),hasMore,nextOffset:hasMore?args.offset+args.limit:null,offset:args.offset,limit:args.limit,sourceUrl:response.url,cached:response.cached,ordering:'CDX URL-key order, then capture timestamp; not globally chronological for URL patterns.'};
 }
 async history(input:unknown) {
  const {groupBy,...args}=historySchema.parse(input);const page=await this.search(args);
  const groups=new Map<string,number>();const byMimeType:Record<string,number>={};const byStatus:Record<string,number>={};
  for(const c of page.captures){const period=groupBy==='year'?c.timestamp.slice(0,4):`${c.timestamp.slice(0,4)}-${c.timestamp.slice(4,6)}`;groups.set(period,(groups.get(period)??0)+1);byMimeType[c.mimetype]=(byMimeType[c.mimetype]??0)+1;byStatus[c.statuscode]=(byStatus[c.statuscode]??0)+1;}
  const timestamps=page.captures.map(c=>c.timestamp).sort();
  return {...page,groupBy,groups:[...groups].sort(([a],[b])=>a.localeCompare(b)).map(([period,count])=>({period,count})),byMimeType,byStatus,firstReturned:timestamps[0]??null,lastReturned:timestamps.at(-1)??null,scope:'Summary of the returned page only, after filters/collapse. These are not lifetime totals or globally earliest/latest captures.'};
 }
 async nearest(input:unknown) {
  const args=nearestSchema.parse(input);const targetTimestamp=normalizeDate(args.date);
  const url=new URL('https://archive.org/wayback/available');url.searchParams.set('url',args.url);url.searchParams.set('timestamp',targetTimestamp);
  const response=await this.http.get(url.href);
  const schema=z.object({archived_snapshots:z.object({closest:z.object({available:z.boolean(),url:z.string(),timestamp,status:z.string()}).optional()})});
  const parsed=schema.safeParse(parseJson(response.body));if(!parsed.success)throw new Error('Invalid availability response from Internet Archive.');
  const closest=parsed.data.archived_snapshots.closest;
  let capture:null|{timestamp:string;replayUrl:string;status:string}=null;
  if(closest?.available){
   const replay=new URL(closest.url);
   if(!['http:','https:'].includes(replay.protocol)||replay.hostname!=='web.archive.org'||replay.username||replay.password||replay.port||!replay.pathname.startsWith(`/web/${closest.timestamp}/`))throw new Error('Invalid replay URL in availability response.');
   replay.protocol='https:';capture={timestamp:closest.timestamp,replayUrl:replay.href,status:closest.status};
  }
  return {url:args.url,targetTimestamp,capture,sourceUrl:response.url,cached:response.cached,note:'Closest available capture reported by the Internet Archive availability API; may be before or after the requested date.'};
 }
 async fetch(input:unknown) {const args=fetchSchema.parse(input);return this.fetchContent(args.url,args.timestamp,args.format,args.maxChars);}
 private async fetchContent(url:string,requestedTimestamp:string,format:'text'|'markdown',maxChars:number) {
  const requestedUrl=replayUrl(requestedTimestamp,url,true);const response:HttpResult=await this.http.get(requestedUrl);
  const match=new URL(response.url).pathname.match(/^\/web\/(\d{14})(?:id_)?\/(https?:\/\/.*)$/);
  if(!match||!validTimestamp(match[1]))throw new Error('Archive returned an unexpected replay location.');
  // The URL is the capture actually served; use its original URL as the base for relative links.
  const actualOriginal=new URL(response.url).href.replace(/^https:\/\/web\.archive\.org\/web\/\d{14}(?:id_)?\//,'');
  if(!validUrl(actualOriginal))throw new Error('Archive returned an invalid original URL.');
  const extracted=extractContent(response.body,response.contentType,actualOriginal,format,maxChars);
  return {url,requestedTimestamp,actualTimestamp:match[1],actualOriginalUrl:actualOriginal,replayUrl:replayUrl(match[1],actualOriginal),sourceUrl:response.url,cached:response.cached,redirected:requestedUrl!==response.url,contentType:response.contentType,mementoDatetime:response.headers['memento-datetime']??null,...extracted,untrustedContent:true};
 }
 async diff(input:unknown) {
  const args=diffSchema.parse(input);
  const before=await this.fetchContent(args.url,args.fromTimestamp,args.format,200000);
  const after=await this.fetchContent(args.url,args.toTimestamp,args.format,200000);
  if(before.truncated||after.truncated)throw new Error('Snapshot exceeds the 200000-character diff input limit. Refusing to compare incomplete content.');
  const result=makeDiff(before.content,after.content,before.actualTimestamp,after.actualTimestamp,args.context,args.maxChars);
  const provenance=(item:typeof before)=>({requestedTimestamp:item.requestedTimestamp,actualTimestamp:item.actualTimestamp,sourceUrl:item.sourceUrl,replayUrl:item.replayUrl,actualOriginalUrl:item.actualOriginalUrl,cached:item.cached,redirected:item.redirected});
  return {url:args.url,format:args.format,before:provenance(before),after:provenance(after),sameCapture:before.sourceUrl===after.sourceUrl,...result,untrustedContent:true};
 }
}
