import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ArchiveService, searchSchema, nearestSchema, fetchSchema } from '../src/archive.js';
const fixture = (name:string) => readFileSync(new URL(`./fixtures/${name}`,import.meta.url),'utf8');
function service(body:string, contentType='application/json', url?:string) {
 const requested:string[]=[];
 const api = new ArchiveService({get:async(input:string)=>{requested.push(input);return {body,contentType,url:url??input,status:200,headers:{},cached:false};}});
 return {api,requested};
}
test('search preserves repeated filters, requests lookahead, maps recorded CDX header and returns next offset', async()=>{
 const {api,requested}=service(fixture('cdx.json'));
 const result=await api.search({url:'example.com/*',filters:['statuscode:200','mimetype:text/html'],limit:2,offset:4});
 const query=new URL(requested[0]).searchParams;
 assert.deepEqual(query.getAll('filter'),['statuscode:200','mimetype:text/html']);
 assert.equal(query.get('limit'),'3'); assert.equal(query.get('offset'),'4');
 assert.equal(result.captures.length,2); assert.equal(result.captures[0].timestamp,'20200101213728');
 assert.equal(result.hasMore,true); assert.equal(result.nextOffset,6);
});
test('history totals and date range apply only to returned page',async()=>{
 const {api}=service(fixture('cdx.json')); const result=await api.history({url:'example.com/*',limit:2});
 assert.equal(result.returnedCount,2); assert.equal(result.groups[0].period,'2020');assert.equal(result.groups[0].count,2);
 assert.equal(result.hasMore,true);assert.match(result.scope,/returned page/);
});
test('nearest uses recorded available API timestamp and upgrades the source replay URL to HTTPS',async()=>{
 const {api,requested}=service(fixture('available.json')); const result=await api.nearest({url:'https://example.com/',date:'2020-01-01'});
 assert.equal(new URL(requested[0]).searchParams.get('timestamp'),'20200101000000');
 assert.equal(result.capture?.timestamp,'20200101231047');assert.match(result.capture!.replayUrl,/^https:\/\/web.archive.org/);
});
test('no available capture is an explicit null; invalid upstream data fails clearly',async()=>{
 assert.equal((await service('{"archived_snapshots":{}}').api.nearest({url:'https://example.com',date:'2020-01-01'})).capture,null);
 await assert.rejects(()=>service('<html>upstream error</html>').api.search({url:'example.com'}),/JSON/);
 await assert.rejects(()=>service('[["timestamp"],["broken"]]').api.search({url:'example.com'}),/CDX/);
});
test('fetch extracts recorded raw HTML with actual replay timestamp after redirect',async()=>{
 const {api,requested}=service(fixture('snapshot.html'),'text/html','https://web.archive.org/web/20200101231047id_/https://example.com/');
 const result=await api.fetch({url:'https://example.com/',timestamp:'20200101000000'});
 assert.match(requested[0],/20200101000000id_/);assert.equal(result.actualTimestamp,'20200101231047');assert.equal(result.requestedTimestamp,'20200101000000');
 assert.match(result.content,/Example Domain/);assert.equal(result.redirected,true);
});
test('input validation rejects bad schemes, userinfo, invalid dates, reversed ranges and out-of-bounds limits',()=>{
 for(const url of ['file:///etc/passwd','https://user:pass@example.com','javascript:alert(1)']) assert.equal(fetchSchema.safeParse({url,timestamp:'20200101000000'}).success,false);
 for(const date of ['2020-02-30','2020-13-01','not-a-date','20200101250000']) assert.equal(nearestSchema.safeParse({url:'https://example.com',date}).success,false);
 assert.equal(searchSchema.safeParse({url:'example.com',limit:1001}).success,false);
 assert.equal(searchSchema.safeParse({url:'example.com',from:'2021',to:'2020'}).success,false);
 assert.equal(searchSchema.safeParse({url:'example.com',filters:['fl:original']}).success,false);
});
test('a CDX row whose original URL has a username is skipped and counted, not fatal (live row seen 2026-12-10)',async()=>{
 const body=JSON.stringify([["timestamp","original","mimetype","statuscode","digest","length"],
  ["20200101231047","https://example.com/","text/html","200","JI6OR3QR4CI526JD6TMMNZNV4QPMPQCH","1226"],
  ["20200103010506","http://bob@example.com/","text/html","200","JI6OR3QR4CI526JD6TMMNZNV4QPMPQCH","1226"],
  ["20200104000000","https://example.com/","text/html","200","JI6OR3QR4CI526JD6TMMNZNV4QPMPQCH","1226"]]);
 const {api}=service(body);
 const result=await api.search({url:'https://example.com/',limit:2});
 assert.equal(result.returnedCount,1); assert.equal(result.skippedCount,1); assert.equal(result.hasMore,true);
 assert.ok(result.captures.every(c=>!c.original.includes('@')));
 const history=await api.history({url:'https://example.com/',limit:5});
 assert.equal(history.returnedCount,2); assert.equal(history.skippedCount,1); assert.equal(history.hasMore,false);
});
