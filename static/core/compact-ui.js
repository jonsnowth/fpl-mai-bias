/* Responsive composition. Move existing controls to preserve their listeners and state. */
(() => {
  const q = s => document.querySelector(s);
  const move = (s, host) => { const el=q(s); if(el && host) host.append(el); };
  const make = (tag, cls, text) => { const el=document.createElement(tag); el.className=cls; if(text) el.textContent=text; return el; };
  document.documentElement.classList.add('compact-ui');
  const toolbar=q('.pitch-toolbar');
  if(!toolbar) return;
  const tools=make('dialog','compact-sheet'); tools.setAttribute('aria-label','เครื่องมือจัดทีม');
  const heading=make('div','compact-sheet-head'); heading.append(make('h2','','เครื่องมือจัดทีม'));
  const close=make('button','btn btn-secondary','ปิด'); close.type='button'; close.addEventListener('click',()=>tools.close()); heading.append(close);
  const body=make('div','compact-sheet-body'); tools.append(heading,body); document.body.append(tools);
  const more=make('button','btn btn-secondary','⋯'); more.type='button'; more.setAttribute('aria-label','เครื่องมือจัดทีม'); more.setAttribute('aria-haspopup','dialog');
  more.addEventListener('click',()=>tools.showModal()); tools.addEventListener('click',e=>{if(e.target===tools) tools.close();});
  const actions=make('div','compact-primary-actions');
  move('#autoLineupBtn',actions); move('#saveSquadBtn',actions);
  for(const s of ['#weekSummaryBtn','#pitchShareMenu','#resetSavedSquadBtn']) move(s,body);
  const legend=make('details','compact-analysis'); legend.append(make('summary','','คำอธิบายสัญลักษณ์')); move('.pitch-legend-bar',legend); body.append(legend);
  const summary=make('details','compact-analysis'); summary.append(make('summary','','วิเคราะห์ความพร้อมทีม')); move('.pth-summary',summary); move('#xiReadinessBar',summary);
  const bench=q('.bench-dock'); bench.after(actions,summary);
  const benchHead=q('.bench-label'); move('#autoBenchBtn',benchHead);
  const chips=q('.fplr-chips-drop');
  move('#pitchFormationSelect',toolbar); move('#pitchStatSelect',toolbar); if(chips) toolbar.append(chips); toolbar.append(more);
  q('#pitchStatSelect').classList.remove('tip-hidden');
  const deadline=make('span','compact-deadline'); move('#deadlineText',deadline); q('.fplr-gw-bar').append(deadline);
  move('#guideBtn',q('#settingsPopover'));
  // Keep analysis mounted so lazy data and delegated events continue to work.
  const side=q('#pitchContent > .sidebar-column');
  if(side){ const analysis=make('details','compact-analysis compact-side'); analysis.append(make('summary','','กัปตัน ชิป และการวิเคราะห์')); side.before(analysis); analysis.append(side); }
  let start=null; const bar=q('.fplr-gw-bar');
  bar.addEventListener('touchstart',e=>{start=e.touches[0].clientX;},{passive:true});
  bar.addEventListener('touchend',e=>{if(start===null)return;const d=e.changedTouches[0].clientX-start;start=null;if(Math.abs(d)>60 && !e.target.closest('select,button,summary'))q(d<0?'#nextGwPitchBtn':'#prevGwPitchBtn')?.click();},{passive:true});
  const scrolls=new Map(); let last=location.hash||'#pitch';
  window.addEventListener('hashchange',()=>{scrolls.set(last,scrollY);last=location.hash;requestAnimationFrame(()=>window.scrollTo(0,scrolls.get(last)||0));});
})();
