import type { SchemaModel } from '@shared/development/database/types'
import { schemaToMermaid } from './export-doc'

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function schemaToHtml(schema: SchemaModel, title = 'Database documentation'): string {
  const tables = schema.tables.map((table) => {
    const columns = table.columns
      .map((column) => `<tr><td><code>${escapeHtml(column.name)}</code></td><td>${escapeHtml(column.type)}</td><td>${column.pk ? 'PK' : ''}${column.notNull ? ' NOT NULL' : ''}${column.unique ? ' UNIQUE' : ''}</td><td>${escapeHtml(column.default ?? '')}</td></tr>`)
      .join('')
    const tableIndexes = schema.indexes.filter((index) => index.table === table.name)
    const indexes = tableIndexes.length
      ? `<h4>Indexes</h4><ul>${tableIndexes.map((index) => `<li><code>${escapeHtml(index.name)}</code>${index.unique ? ' (UNIQUE)' : ''}: ${index.columns.map((column) => `<code>${escapeHtml(column)}</code>`).join(', ')}</li>`).join('')}</ul>`
      : ''
    const references = table.columns.filter((column) => column.references)
    const foreignKeys = references.length
      ? `<h4>Foreign keys</h4><ul>${references.map((column) => `<li><code>${escapeHtml(column.name)}</code> → <code>${escapeHtml(column.references!.table)}</code>${column.references!.column ? `(${escapeHtml(column.references!.column)})` : ''}</li>`).join('')}</ul>`
      : ''
    return `<section class="table-card" id="table-${encodeURIComponent(table.name)}"><h3><code>${escapeHtml(table.name)}</code></h3><table><thead><tr><th>Column</th><th>Type</th><th>Constraints</th><th>Default</th></tr></thead><tbody>${columns}</tbody></table>${indexes}${foreignKeys}</section>`
  }).join('\n')
  const views = schema.views.length
    ? `<section><h2>Views</h2>${schema.views.map((view) => `<article><h3><code>${escapeHtml(view.name)}</code></h3><pre>${escapeHtml(view.sql)}</pre></article>`).join('')}</section>`
    : ''
  const triggers = schema.triggers.length
    ? `<section><h2>Triggers</h2>${schema.triggers.map((trigger) => `<article><h3><code>${escapeHtml(trigger.name)}</code></h3><pre>${escapeHtml(trigger.sql)}</pre></article>`).join('')}</section>`
    : ''
  const toc = schema.tables.map((table) => `<li><a href="#table-${encodeURIComponent(table.name)}">${escapeHtml(table.name)}</a></li>`).join('')
  const mermaid = schemaToMermaid(schema)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;margin:0;padding:24px;color:#1d2939;background:#fff;line-height:1.5}
main{max-width:1040px;margin:0 auto}
table{border-collapse:collapse;width:100%;margin:8px 0 16px;font-size:13px}
th,td{border:1px solid #d0d5dd;padding:4px 8px;text-align:left;vertical-align:top}
th{background:#f2f4f7}
pre{background:#f9fafb;border:1px solid #e4e7ec;padding:10px;overflow:auto;font-size:12px}
code{font-family:ui-monospace,SFMono-Regular,monospace}
.toolbar{display:flex;gap:8px;margin-bottom:16px}
.toolbar input{flex:1;padding:6px 8px;border:1px solid #d0d5dd;border-radius:6px}
.table-card{margin-bottom:20px}
nav ul{columns:2;padding-left:20px}
@media print{body{padding:0}.toolbar{display:none}section{break-inside:avoid}a{color:inherit;text-decoration:none}}
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
<div class="toolbar"><input type="search" id="filter" placeholder="Filter tables and columns" aria-label="Filter tables and columns"></div>
<nav aria-label="Tables"><h2>Tables (${schema.tables.length})</h2><ul>${toc}</ul></nav>
${tables || '<p>No tables.</p>'}
${views}
${triggers}
<section><h2>ER diagram (Mermaid)</h2><pre class="mermaid">${escapeHtml(mermaid)}</pre></section>
</main>
<script>
(function(){
  var input=document.getElementById('filter');
  if(!input)return;
  input.addEventListener('input',function(){
    var q=input.value.trim().toLowerCase();
    document.querySelectorAll('.table-card').forEach(function(card){
      var text=(card.textContent||'').toLowerCase();
      card.hidden=q.length>0&&text.indexOf(q)===-1;
    });
  });
})();
</script>
</body>
</html>
`
}