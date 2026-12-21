#!/usr/bin/env bash
# Single-file Claude Code status line. One node process: it reads the payload
# from stdin, resolves the git branch in-process (no second spawn, no shell
# git line), and renders everything native from the JSON.
exec node -e '
const cp=require("child_process");
let d="";
process.stdin.on("data",c=>d+=c);
process.stdin.on("end",()=>{
  let p={}; try{p=JSON.parse(d)}catch{}
  const R="\x1b[0m";
  // muted truecolour palette (Codex-CLI-like): semantic ANSI codes map to soft tones
  const PAL={"0;31":"38;2;224;96;96","0;32":"38;2;138;178;140","0;33":"38;2;205;178;120",
             "0;35":"38;2;170;150;200","0;36":"38;2;130;170;185","0;90":"38;2;110;110;118"};
  const c=(s,col)=>"\x1b["+(PAL[col]||col)+"m"+s+R;
  const SEP=c("|","0;90");
  const parts=[];

  // branch — resolved in-process via execFileSync (no shell, no extra spawn;
  // main red = commit guard, amber otherwise)
  const cwd=(p?.workspace?.current_dir||p?.cwd||"").replace(/\\/g,"/");
  let branch="";
  if(cwd){
    try{
      branch=cp.execFileSync("git",["-C",cwd,"--no-optional-locks","symbolic-ref","--short","HEAD"],
        {stdio:["ignore","pipe","ignore"]}).toString().trim();
    }catch{}
  }
  if(branch){
    const col=(branch==="main"||branch==="master")?"0;31":"0;33";
    parts.push(c(branch,col));
  }

  // worktree — which linked worktree you are in (silent in the main tree);
  // grey identity, sits with the branch it belongs to. We deliberately do NOT
  // render session_name or pr here: Claude Code already shows the session name
  // (banner above the chat) and the PR (native footer badge the pr.* payload
  // mirrors). Replicating native UI just wastes width — see ROADMAP.
  const wt=p?.workspace?.git_worktree;
  if(wt) parts.push(c("wt:"+wt,"0;90"));

  // model.display_name direct
  const model=p?.model?.display_name||"";
  if(model) parts.push(c(model,"0;35"));

  // reasoning effort
  const eff=p?.effort?.level;
  if(eff) parts.push(c("E:"+eff,"0;36"));

  // Count user prompts, excluding tool results and synthetic transcript entries.
  if(p.transcript_path){
    try{
      const records=require("fs").readFileSync(p.transcript_path,"utf8").split("\n");
      const seen=new Set();
      let turns=0;
      for(const line of records){
        try{
          const entry=JSON.parse(line), content=entry.message?.content;
          if(entry.type!=="user" || entry.isMeta || entry.isCompactSummary) continue;
          if(typeof content!=="string" && !(Array.isArray(content) && content.some(b=>b.type==="text"))) continue;
          if(entry.uuid && seen.has(entry.uuid)) continue;
          if(entry.uuid) seen.add(entry.uuid);
          turns++;
        }catch{}
      }
      parts.push(c("turns:"+turns,"0;90"));
    }catch{}
  }

  // lines changed from cost
  const add=p?.cost?.total_lines_added||0, del=p?.cost?.total_lines_removed||0;
  if(add||del) parts.push(c("+"+add,"0;32")+"/"+c("-"+del,"0;31"));

  // session cost — only meaningful on pay-go (API/Console). On a Pro/Max
  // subscription you pay a flat fee, so total_cost_usd is a phantom pay-go
  // estimate ("may differ from your actual bill"). rate_limits only ships to
  // subscribers, so its presence is the tell: hide the dollar figure there and
  // let the quota segments carry "spend" instead.
  const onSub=p?.rate_limits!=null;
  const cost=p?.cost?.total_cost_usd||0;
  if(cost>0 && !onSub) parts.push(c("$"+cost.toFixed(2),"0;32"));

  // bar with optional pacing marker
  const bar=(pct,pace,w=8)=>{
    const fill=Math.round(pct/100*w);
    const mark=pace!=null?Math.min(w-1,Math.floor(pace/100*w)):-1;
    let s="";
    for(let i=0;i<w;i++){
      if(i===mark) s+="\x1b[38;2;200;200;205m│\x1b[0m";   // soft-white pacing marker
      else s+=i<fill?"█":"░";
    }
    return s;
  };
  const tcol=pct=> pct<45?"0;32":pct<70?"0;33":"0;31"; // green/amber/red (rate limits, no pacing)
  const ccol=pct=> pct<15?"0;32":pct<50?"0;33":"0;31"; // context: conservative — amber at 15%, red at 50%

  // burn-aware colour for rate limits: they reset on a rolling clock, so what
  // matters is usage vs. how far through the window you are (the pacing marker),
  // not the raw %. Project current burn to the reset — under the pace line lands
  // with headroom (green), well ahead of it exhausts early (red). Falls back to
  // raw thresholds when there is no reset time to pace against.
  const bcol=(pct,pace)=>{
    if(pace==null) return tcol(pct);            // no pacing info → raw thresholds
    if(pct<15) return "0;32";                   // negligible usage → green (no early-window noise)
    if(pct>=90) return "0;31";                  // near the cap: red regardless of pace
    const proj=pct*100/Math.max(pace,8);        // projected % at reset (clamp early window)
    if(proj<90)  return pct<80?"0;32":"0;33";   // headroom → green (amber if abs usage high)
    if(proj<110) return "0;33";                 // lands near the cap → amber
    return pct<25?"0;33":"0;31";                // projected to blow it → red (amber if abs still low)
  };

  // Use the active model window; preserve the custom context colour thresholds.
  const cxw=p?.context_window||{};
  const usage=cxw.current_usage;
  const counts=usage ? [usage.input_tokens,usage.cache_creation_input_tokens,usage.cache_read_input_tokens] : [];
  const tokens=counts.some(Number.isFinite) ? counts.reduce((sum,n)=>sum+(Number.isFinite(n)?n:0),0) : null;
  const size=cxw.context_window_size;
  const pct=tokens!=null && tokens>=0 && Number.isFinite(size) && size>0 ? tokens*100/size
    : Number.isFinite(cxw.used_percentage) ? cxw.used_percentage : null;
  if(Number.isFinite(pct)){
    const fmt=n=>n>=1000000?+(n/1000000).toFixed(1)+"M":n>=1000?+(n/1000).toFixed(1)+"k":String(n);
    const detail=tokens!=null && tokens>=0 && Number.isFinite(size) && size>0 ? " "+fmt(tokens)+"/"+fmt(size) : "";
    parts.push(c("ctx:"+Math.floor(pct)+"%"+detail,ccol(pct)));
  }


  // reset-time + pacing helpers
  const now=Date.now()/1000;
  const rt=ts=>{
    if(!ts)return""; let s=ts-now; if(s<0)return"";
    const day=Math.floor(s/86400);
    if(day>=1){ const h=Math.floor(s%86400/3600); return h?(day+"d"+h+"h"):(day+"d"); }
    const h=Math.floor(s/3600),m=Math.floor(s%3600/60);
    return h?(h+"h"+m+"m"):(m+"m");
  };
  const pace=(ts,win)=>{ if(!ts)return null; const f=(now-(ts-win))/win; return Math.max(0,Math.min(100,f*100)); };

  // rate limit segment (Pro/Max only; each window may be independently absent).
  const limit=(rl,label,win)=>{
    if(!rl||rl.used_percentage==null)return;
    const u=Math.floor(rl.used_percentage);
    const pc=pace(rl.resets_at,win);
    let s=c(label+":"+u+"%",bcol(u,pc))+bar(u,pc);
    const t=rt(rl.resets_at); if(t) s+=c("→"+t,"0;90");
    parts.push(s);
  };
  limit(p?.rate_limits?.five_hour,"5h",18000);   // 5h = 18000s
  limit(p?.rate_limits?.seven_day,"7d",604800);  // 7d = 604800s

  process.stdout.write(parts.join(SEP));
});
' 2>/dev/null
