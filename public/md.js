/* Minimal, XSS-safe markdown renderer for RECURSA reports (headings, lists, tables, links, bold/italic/code).
   Everything is HTML-escaped FIRST; only http(s) links are ever turned into anchors. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.RecursaMD = api;
})(typeof self !== 'undefined' ? self : this, function () {
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function inline(s) {
    var holds = [];
    var t = esc(s).replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, function (m, text, url) {
      holds.push('<a href="' + url + '" target="_blank" rel="noopener noreferrer nofollow">' + text + '</a>');
      return '\u0000' + (holds.length - 1) + '\u0000';
    });
    t = t.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[\s(])_([^_]+)_(?=[\s).,;:]|$)/g, '$1<em>$2</em>');
    return t.replace(/\u0000(\d+)\u0000/g, function (m, i) { return holds[+i]; });
  }
  function cells(line) { return line.replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); }); }
  function render(md) {
    var lines = String(md).split('\n'), out = [], i = 0;
    while (i < lines.length) {
      var l = lines[i], m;
      if (!l.trim()) { i++; continue; }
      if ((m = l.match(/^(#{1,3}) (.*)$/))) { out.push('<h' + (m[1].length + 1) + '>' + inline(m[2]) + '</h' + (m[1].length + 1) + '>'); i++; continue; }
      if (/^\|/.test(l) && /^\|[\s:|-]+\|?$/.test(lines[i + 1] || '')) {
        var head = cells(l), rows = []; i += 2;
        while (i < lines.length && /^\|/.test(lines[i])) { rows.push(cells(lines[i])); i++; }
        out.push('<table><thead><tr>' + head.map(function (h) { return '<th>' + inline(h) + '</th>'; }).join('') + '</tr></thead><tbody>' +
          rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + inline(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>');
        continue;
      }
      if (/^- /.test(l)) { var li = []; while (i < lines.length && /^- /.test(lines[i])) { li.push('<li>' + inline(lines[i].slice(2)) + '</li>'); i++; } out.push('<ul>' + li.join('') + '</ul>'); continue; }
      if (/^\d+\. /.test(l)) { var ol = []; while (i < lines.length && /^\d+\. /.test(lines[i])) { ol.push('<li>' + inline(lines[i].replace(/^\d+\. /, '')) + '</li>'); i++; } out.push('<ol>' + ol.join('') + '</ol>'); continue; }
      out.push('<p>' + inline(l) + '</p>'); i++;
    }
    return out.join('\n');
  }
  return { render: render, esc: esc };
});
