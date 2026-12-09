import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import { structuredPatch, formatPatch } from 'diff';

export type ContentFormat = 'text' | 'markdown';
export function extractContent(body:string, contentType:string, originalUrl:string, format:ContentFormat, maxChars:number) {
 const mime=contentType.split(';')[0].trim().toLowerCase();
 let content:string; let title:string|null=null;
 if (mime==='text/html' || mime==='application/xhtml+xml') {
  const {document}=parseHTML(body);
  title=document.querySelector('title')?.textContent?.trim() || null;
  for (const el of document.querySelectorAll('script,style,noscript,template,svg,iframe,object,embed,form,head,[hidden],[aria-hidden="true"],#wm-ipp-base,#wm-ipp-print')) el.remove();
  for (const el of document.querySelectorAll('[style]')) {
   if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(el.getAttribute('style') ?? '')) el.remove();
  }
  for (const el of document.querySelectorAll('a')) {
   try {
    const url=new URL(el.getAttribute('href') ?? '',originalUrl);
    if (['http:','https:','mailto:'].includes(url.protocol) && !url.username && !url.password) el.setAttribute('href',url.href);
    else el.removeAttribute('href');
   } catch {el.removeAttribute('href');}
  }
  // Image alt text is useful; remote Markdown images would trigger client-side loads.
  for(const el of document.querySelectorAll('img')) el.replaceWith(document.createTextNode(el.getAttribute('alt') ?? ''));
  const root=document.body?.innerHTML ? document.body : document.documentElement;
  if(format==='markdown') {
   const converter=new TurndownService({headingStyle:'atx',codeBlockStyle:'fenced',bulletListMarker:'-'});
   content=converter.turndown(root?.innerHTML ?? '').trim();
  } else {
   // Explicit traversal avoids innerText implementation differences and preserves block boundaries.
   const blocks=new Set(['P','DIV','H1','H2','H3','H4','H5','H6','LI','UL','OL','SECTION','ARTICLE','MAIN','HEADER','FOOTER','NAV','TR','PRE','BLOCKQUOTE']);
   const parts:string[]=[];
   function walk(node:Node, pre=false):void {
    if(node.nodeType===3){parts.push(pre ? node.textContent ?? '' : (node.textContent ?? '').replace(/\s+/g,' '));return;}
    if(node.nodeType!==1)return;
    const el=node as Element; const block=blocks.has(el.tagName);
    if(block)parts.push('\n');
    if(el.tagName==='BR')parts.push('\n');
    if(el.tagName==='TD'||el.tagName==='TH')parts.push('\t');
    for(const child of Array.from(el.childNodes))walk(child,pre||el.tagName==='PRE');
    if(block)parts.push('\n');
   }
   if(root)walk(root);
   content=parts.join('').replace(/ *\n */g,'\n').replace(/\n{3,}/g,'\n\n').trim();
  }
 } else if(mime.startsWith('text/') || ['application/json','application/xml','application/javascript','application/rss+xml','application/atom+xml'].includes(mime)) {
  content=body.replace(/\r\n/g,'\n').trim();
 } else throw new Error(`Unsupported snapshot content type: ${mime || 'missing'}. Only HTML and textual content are supported.`);
 return {title,format,content:content.slice(0,maxChars),totalChars:content.length,truncated:content.length>maxChars};
}

export function makeDiff(before:string,after:string,beforeLabel:string,afterLabel:string,context:number,maxChars:number) {
 if(before===after)return {changed:false,diff:'',addedLines:0,removedLines:0,totalChars:0,truncated:false};
 const patch=structuredPatch(beforeLabel,afterLabel,before,after,'','',{context,timeout:2000,maxEditLength:20000});
 if(!patch)throw new Error('Diff is too complex; choose smaller snapshots or a narrower date range.');
 const full=formatPatch(patch);
 let addedLines=0,removedLines=0;
 for(const hunk of patch.hunks) for(const line of hunk.lines){if(line.startsWith('+'))addedLines++;else if(line.startsWith('-'))removedLines++;}
 return {changed:true,diff:full.slice(0,maxChars),addedLines,removedLines,totalChars:full.length,truncated:full.length>maxChars};
}
