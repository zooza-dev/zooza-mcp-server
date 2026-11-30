/**
 * Chart renderer for the shared MCP Apps view (../confirm-card/view.ts inlines it inside
 * its IIFE, so it can use that scope's h(), t(), money(), locale, resize()).
 *
 * Inline SVG, no library, no CDN. Numbers are parsed ONLY to place marks; every label and
 * table cell shows the value the endpoint returned. Nothing is summed, stacked into a
 * computed total, averaged or derived. pie/stacked_bar render as grouped bars (no computed
 * shares or stack totals); area renders as a line.
 *
 * Plain ES5 string — no backticks, no "${", no closing script tag.
 */
export const CHART_CSS = /* css */ `
.z2.card.zchart{max-width:680px}
.chart_svg{display:block;width:100%;height:auto}
.chart_svg text{font-size:10px;fill:var(--m-muted)}
.chart_svg .axis{stroke:var(--m-border);stroke-width:1}
.chart_svg .grid{stroke:var(--m-border);stroke-width:1;stroke-dasharray:2 3}
.chart_legend{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px}
.chart_legend .sw{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
.chart_kpis{display:flex;flex-wrap:wrap;gap:10px}
.chart_kpi{border:1px solid var(--m-border);border-radius:12px;padding:8px 12px;min-width:120px}
.chart_kpi .v{font-size:20px;font-weight:700;color:var(--z-accent);font-variant-numeric:tabular-nums}
.chart_kpi .l{font-size:12px;color:var(--m-label)}
.chart_tbl{max-height:220px;overflow:auto;border:1px solid var(--m-border);border-radius:12px}
.chart_tbl table{width:100%;border-collapse:collapse;font-size:12px}
.chart_tbl th{position:sticky;top:0;background:var(--m-cell);text-align:left;padding:5px 8px;font-size:11px;color:var(--m-label);text-transform:uppercase;letter-spacing:.4px}
.chart_tbl td{padding:5px 8px;border-top:1px solid var(--m-border)}
.chart_tbl td.num{text-align:right;font-variant-numeric:tabular-nums}
`;

export const CHART_JS = `
var CHART="zooza.chart";
var CH_COLORS=["var(--z-accent)","var(--m-info)","#7a5af8","var(--m-success)","#e04f8b","var(--m-warning)","#6A6C61","#2f80ed"];
var chv={p:null};
function chNum(v){if(v===null||v===undefined||v==="")return null;var n=Number(v);return isFinite(n)?n:null;}
function chMeta(p,id){for(var i=0;i<p.metrics.length;i++)if(p.metrics[i].metric===id)return p.metrics[i];return {metric:id,label:id,unit:null,currency:p.currency,aggregation:null};}
function chFmt(v,m){if(v===null||v===undefined)return"—";var n=chNum(v);if(n===null)return String(v);if(m&&(m.unit==="currency"||m.unit==="money"||m.currency))return money(n,m.currency||null);try{return new Intl.NumberFormat(locale,{maximumFractionDigits:2}).format(n);}catch(e){return String(v);}}
function svgEl(tag,attrs,kids){var el=document.createElementNS("http://www.w3.org/2000/svg",tag);for(var k in attrs)el.setAttribute(k,attrs[k]);(kids||[]).forEach(function(c){if(c===null||c===undefined)return;el.append(typeof c==="string"?document.createTextNode(c):c);});return el;}
function chModel(p){
 var groups=[],gl={},series=[],sl={};
 p.rows.forEach(function(r){
  if(!(r.group in gl)){groups.push(r.group);gl[r.group]=r.group_label||r.group;}
  var key=r.metric+(r.segment!==null&&r.segment!==undefined?"|"+r.segment:"");
  if(!(key in sl)){series.push(key);var m=chMeta(p,r.metric);sl[key]=(p.metrics.length>1||r.segment===null||r.segment===undefined?m.label:"")+(r.segment!==null&&r.segment!==undefined?(p.metrics.length>1?" · ":"")+(r.segment_label||r.segment):"");}
 });
 var cell={};p.rows.forEach(function(r){var key=r.metric+(r.segment!==null&&r.segment!==undefined?"|"+r.segment:"");cell[key+"#"+r.group]=r;});
 return {groups:groups,gl:gl,series:series,sl:sl,cell:cell};
}
function chSvg(p,md){
 var W=640,H=250,L=64,R=12,T=12,B=46,iw=W-L-R,ih=H-T-B;
 var vals=[];md.series.forEach(function(s){md.groups.forEach(function(g){var r=md.cell[s+"#"+g];var n=r?chNum(r.value):null;if(n!==null)vals.push(n);});});
 var lo=Math.min(0,Math.min.apply(null,vals.length?vals:[0])),hi=Math.max(0,Math.max.apply(null,vals.length?vals:[1]));if(hi===lo)hi=lo+1;
 function y(n){return T+ih-(n-lo)/(hi-lo)*ih;}
 var svg=svgEl("svg",{class:"chart_svg",viewBox:"0 0 "+W+" "+H,role:"img"});
 for(var i=0;i<=4;i++){var gv=lo+(hi-lo)*i/4;var gy=y(gv);svg.append(svgEl("line",{class:"grid",x1:L,x2:W-R,y1:gy,y2:gy}));svg.append(svgEl("text",{x:L-6,y:gy+3,"text-anchor":"end"},[chFmt(Math.round(gv*100)/100,null)]));}
 svg.append(svgEl("line",{class:"axis",x1:L,x2:W-R,y1:y(0),y2:y(0)}));
 var n=md.groups.length,step=iw/Math.max(1,n);
 var line=(p.chart_type==="line"||p.chart_type==="area")&&n>1;
 md.groups.forEach(function(g,gi){var lx=L+step*gi+step/2;var lab=md.gl[g];if(lab.length>14)lab=lab.slice(0,13)+"…";var tx=svgEl("text",{x:lx,y:H-B+14,"text-anchor":n>8?"end":"middle",transform:n>8?"rotate(-35 "+lx+" "+(H-B+14)+")":""},[lab]);svg.append(tx);});
 md.series.forEach(function(s,si){
  var color=CH_COLORS[si%CH_COLORS.length];var metric=s.split("|")[0];var m=chMeta(p,metric);
  if(line){
   var pts=[];md.groups.forEach(function(g,gi){var r=md.cell[s+"#"+g];var v=r?chNum(r.value):null;if(v!==null)pts.push([L+step*gi+step/2,y(v),r]);});
   if(pts.length>1)svg.append(svgEl("polyline",{points:pts.map(function(q){return q[0]+","+q[1];}).join(" "),fill:"none",style:"stroke:"+color,"stroke-width":2}));
   pts.forEach(function(q){svg.append(svgEl("circle",{cx:q[0],cy:q[1],r:3,style:"fill:"+color},[svgEl("title",{},[md.sl[s]+" · "+md.gl[q[2].group]+": "+chFmt(q[2].value,m)])]));});
  }else{
   var bw=Math.max(2,(step*0.8)/md.series.length);
   md.groups.forEach(function(g,gi){var r=md.cell[s+"#"+g];var v=r?chNum(r.value):null;if(v===null)return;var x=L+step*gi+step*0.1+bw*si;var y0=y(0),y1=y(v);
    svg.append(svgEl("rect",{x:x,y:Math.min(y0,y1),width:Math.max(1,bw-1),height:Math.max(1,Math.abs(y1-y0)),rx:2,style:"fill:"+color},[svgEl("title",{},[md.sl[s]+" · "+md.gl[g]+": "+chFmt(r.value,m)])]));});
  }
 });
 return svg;
}
function chartBlock(p){
 var box=h("div",null,[]);var md=chModel(p);
 if(!p.rows.length){box.append(h("div","notice notice_info",[t("chart_empty")]));return box;}
 if(p.chart_type==="kpi"&&md.groups.length===1){
  var k=h("div","chart_kpis");md.series.forEach(function(s){var r=md.cell[s+"#"+md.groups[0]];k.append(h("div","chart_kpi",[h("div","v",[chFmt(r?r.value:null,chMeta(p,s.split("|")[0]))]),h("div","l",[md.sl[s]||chMeta(p,s.split("|")[0]).label])]));});box.append(k);
 }else{
  box.append(chSvg(p,md));
  if(md.series.length>1||md.sl[md.series[0]]){var lg=h("div","chart_legend");md.series.forEach(function(s,si){var sw=h("span","sw");sw.style.background=CH_COLORS[si%CH_COLORS.length];lg.append(h("span",null,[sw,md.sl[s]||chMeta(p,s.split("|")[0]).label]));});box.append(lg);}
 }
 var tb=h("table"),hr=h("tr");[t("chart_group"),md.series.length>1?t("chart_series"):null,t("chart_value")].forEach(function(c){if(c!==null)hr.append(h("th",null,[c]));});tb.append(h("thead",null,[hr]));
 var body=h("tbody");md.groups.forEach(function(g){md.series.forEach(function(s){var r=md.cell[s+"#"+g];if(!r)return;var tr=h("tr");tr.append(h("td",null,[md.gl[g]]));if(md.series.length>1)tr.append(h("td",null,[md.sl[s]]));tr.append(h("td","num",[chFmt(r.value,chMeta(p,r.metric))]));body.append(tr);});});
 tb.append(body);box.append(h("div","chart_tbl",[tb]));
 return box;
}
function chartSub(p){var s=!p.period.from?t("chart_last_months",{n:p.period.last_months}):p.period.from===p.period.to?p.period.from:p.period.from+" – "+p.period.to;if(p.partial===true||(Array.isArray(p.partial)&&p.partial.length))s+=" · "+t("chart_partial");if(p.as_of)s+=" · "+t("chart_as_of",{d:p.as_of});return s;}
function renderChart(){
 var p=chv.p,root=document.getElementById("root");root.replaceChildren();
 var card=h("section","z2 card zchart");
 card.append(h("div","card_header",[logo(),h("div","head-text",[h("h3",null,[p.title]),h("div","sub",[chartSub(p)])])]));
 var body=h("div","mcp_body",[chartBlock(p)]);if(p.note)body.append(h("div","cnote",[p.note]));
 card.append(body);root.append(card);resize();
}
`;

/** English strings the chart adds to the view's I18N (merged like the table strings). */
export const CHART_I18N_EN: Record<string, string> = {
  chart_empty: "Zooza returned no values for this chart.",
  chart_group: "Group",
  chart_series: "Series",
  chart_value: "Value",
  chart_partial: "current month is partial",
  chart_as_of: "data as of {d}",
  chart_last_months: "last {n} months",
  chart: "Chart",
  target: "Dashboard",
  visibility: "Visibility",
  "network_add_chart_to_dashboard": "Add chart to dashboard",
  "apply.add_chart": "Add to dashboard",
};
