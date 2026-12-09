import test from 'node:test';
import assert from 'node:assert/strict';
import { extractContent, makeDiff } from '../src/content.js';

const html = `<html><head><title>Old &amp; New</title><style>SECRET CSS</style></head><body>
<div id="wm-ipp-base">Archive toolbar</div><nav>Menu</nav><main><h1>Hello &amp; welcome</h1><p>First <strong>bold</strong> paragraph.</p><p>Second <a href="/about">About</a>.</p><a href="javascript:alert(1)">bad link</a><img src="https://tracker.test/pixel" alt="A diagram"><script>SECRET SCRIPT</script><div hidden>SECRET HIDDEN</div><form>SECRET FORM</form></main></body></html>`;
test('Markdown removes executable/chrome/hidden content, preserves structure and resolves links', () => {
 const result = extractContent(html,'text/html; charset=utf-8','https://example.com/path','markdown',30000);
 assert.equal(result.title,'Old & New');
 assert.match(result.content,/# Hello & welcome/);
 assert.match(result.content,/\*\*bold\*\*/);
 assert.match(result.content,/\[About\]\(https:\/\/example.com\/about\)/);
 assert.doesNotMatch(result.content,/SECRET|Archive toolbar|javascript:|tracker.test|!\[/);
 assert.equal(result.truncated,false);
});
test('plain text separates paragraphs and decodes entities without Markdown syntax', () => {
 const result = extractContent(html,'text/html','https://example.com/','text',30000);
 assert.match(result.content,/Hello & welcome\n/);
 assert.match(result.content,/First bold paragraph\.\n/);
 assert.doesNotMatch(result.content,/\*\*|<strong>|SECRET/);
});
test('plain text body is never interpreted as HTML and truncation is explicit', () => {
 const result = extractContent('2 < 3 & stays literal','text/plain','https://example.com','text',5);
 assert.equal(result.content,'2 < 3'); assert.equal(result.truncated,true); assert.equal(result.totalChars,21);
});
test('binary content is rejected instead of returned as unreadable text', () => {
 assert.throws(()=>extractContent('%PDF','application/pdf','https://example.com','text',100),/Unsupported/);
});
test('diff provides actual additions/removals and reports a bounded patch', () => {
 const result = makeDiff('Old\nKeep\n','New\nKeep\n','20200101000000','20240101000000',3,10000);
 assert.match(result.diff,/-Old\n\+New/); assert.equal(result.addedLines,1); assert.equal(result.removedLines,1); assert.equal(result.changed,true); assert.equal(result.truncated,false);
 const same = makeDiff('same','same','a','b',3,1000); assert.equal(same.changed,false); assert.equal(same.diff,'');
 assert.equal(makeDiff('a','b','a','b',3,5).truncated,true);
});
