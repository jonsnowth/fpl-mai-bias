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
  tools.addEventListener('click',e=>{if(e.target.closest('#weekSummaryBtn,#exportPitchBtn,#shareGwCardBtn,#resetSavedSquadBtn')) tools.close();},true);
  // Keep evaluation above the model tuning controls in both visual and reading order.
  const modelGrid = q('#tab-model .mwx-grid');
  if (modelGrid) {
    const evaluation = make('div', 'compact-model-evaluation');
    modelGrid.before(evaluation);
    move('#backtestCard', evaluation);
    move('#modelGwEvalCard', evaluation);
    const settings = make('details', 'compact-analysis');
    settings.append(make('summary', '', 'สูตรและค่าขั้นสูง'));
    modelGrid.before(settings);
    settings.append(modelGrid);
  }

  const injBar = q('#inj-sub-injuries .section-toolbar .filter-row');
  if (injBar) {
    const injTrigger = make('button', 'btn btn-secondary inj-filter-trigger', 'ตัวกรองตัวเจ็บ');
    injTrigger.type = 'button';
    injTrigger.setAttribute('aria-haspopup', 'dialog');
    const injSheet = make('dialog', 'compact-sheet inj-filter-sheet');
    injSheet.setAttribute('aria-label', 'ตัวกรองตัวเจ็บ');
    const injHeading = make('div', 'compact-sheet-head');
    const injClose = make('button', 'btn btn-primary', 'เสร็จ');
    injClose.type = 'button';
    injHeading.append(make('h2', '', 'ตัวกรองตัวเจ็บ'), injClose);
    const injBody = make('div', 'compact-sheet-body');
    injSheet.append(injHeading, injBody);
    const injAnchor = document.createComment('injury filters');
    injBar.before(injAnchor, injTrigger, injSheet);
    const keep = [...injBar.querySelectorAll('#injSearchInput, label')];
    const extras = [...injBar.children].filter((el) => !keep.includes(el) && el.id !== 'injSearchInput');
    const injNarrow = matchMedia('(max-width: 760px)');
    const arrangeInj = () => {
      if (injNarrow.matches) {
        extras.forEach((el) => injBody.append(el));
      } else {
        if (injSheet.open) injSheet.close();
        extras.forEach((el) => injBar.append(el));
      }
    };
    injTrigger.addEventListener('click', () => injSheet.showModal());
    injClose.addEventListener('click', () => injSheet.close());
    injNarrow.addEventListener('change', arrangeInj);
    arrangeInj();
  }

  const scoutFilters = q('.scout-accordion');
  if (scoutFilters) {
    const filterTrigger = make('button', 'btn btn-secondary scout-filter-trigger', 'ตัวกรองนักเตะ');
    filterTrigger.type = 'button';
    filterTrigger.setAttribute('aria-haspopup', 'dialog');
    const filterSheet = make('dialog', 'compact-sheet scout-filter-sheet');
    filterSheet.setAttribute('aria-label', 'ตัวกรองนักเตะ');
    const filterHeading = make('div', 'compact-sheet-head');
    const filterClose = make('button', 'btn btn-primary', 'เสร็จ');
    filterClose.type = 'button';
    filterHeading.append(make('h2', '', 'ตัวกรองนักเตะ'), filterClose);
    filterSheet.append(filterHeading);
    const filterAnchor = document.createComment('scout filters');
    scoutFilters.before(filterAnchor, filterTrigger, filterSheet);
    const narrow = matchMedia('(max-width: 760px)');
    const arrangeFilters = () => {
      if (narrow.matches) {
        filterSheet.append(scoutFilters);
        scoutFilters.open = true;
      } else {
        if (filterSheet.open) filterSheet.close();
        filterAnchor.after(scoutFilters);
        scoutFilters.open = false;
      }
    };
    filterTrigger.addEventListener('click', () => filterSheet.showModal());
    filterClose.addEventListener('click', () => filterSheet.close());
    narrow.addEventListener('change', arrangeFilters);
    arrangeFilters();
  }
  const actions=make('div','compact-primary-actions');
  move('#autoLineupBtn',actions); move('#saveSquadBtn',actions);
  for(const s of ['#weekSummaryBtn','#pitchShareMenu','#resetSavedSquadBtn']) move(s,body);
  const legend=make('details','compact-analysis'); legend.append(make('summary','','คำอธิบายสัญลักษณ์')); move('.pitch-legend-bar',legend); body.append(legend);
  const summary=make('details','compact-analysis'); summary.append(make('summary','','วิเคราะห์ความพร้อมทีม')); move('.pth-summary',summary); move('#xiReadinessBar',summary);
  const bench=q('.bench-dock');
  const kpi=q('.pitch-column .fplr-kpi-bar');
  (kpi || bench).after(actions);
  bench.after(summary);
  const benchHead=q('.bench-label'); move('#autoBenchBtn',benchHead);
  const chips=q('.fplr-chips-drop');
  move('#pitchFormationSelect',toolbar); move('#pitchStatSelect',toolbar); if(chips) toolbar.append(chips); toolbar.append(more);
  q('#pitchStatSelect').classList.remove('tip-hidden');
  const deadline=make('span','compact-deadline'); const deadlineText=q('#deadlineText'); deadline.append(deadlineText.cloneNode(true)); deadline.firstElementChild.removeAttribute('id'); new MutationObserver(()=>{deadline.firstElementChild.textContent=deadlineText.textContent; deadline.title=deadlineText.title;}).observe(deadlineText,{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:['title']}); q('.fplr-gw-bar').append(deadline);
  move('#guideBtn',q('#settingsPopover'));
  // Keep analysis mounted so lazy data and delegated events continue to work.
  const side=q('#pitchContent > .sidebar-column');
  if(side){ const analysis=make('details','compact-analysis compact-side'); analysis.append(make('summary','','กัปตัน ชิป และการวิเคราะห์')); side.before(analysis); analysis.append(side); }
  let start=null; const bar=q('.fplr-gw-bar');
  bar.addEventListener('touchstart',e=>{start=e.touches[0];},{passive:true});
  bar.addEventListener('touchend',e=>{if(start===null)return;const end=e.changedTouches[0];const d=end.clientX-start.clientX;const dy=end.clientY-start.clientY;start=null;if(Math.abs(d)>60 && Math.abs(d)>Math.abs(dy)*1.5 && !e.target.closest('select,button,summary'))q(d<0?'#nextGwPitchBtn':'#prevGwPitchBtn')?.click();},{passive:true});
  const scrolls=new Map(); let last=location.hash||'#pitch';
  window.addEventListener('hashchange',()=>{scrolls.set(last,scrollY);last=location.hash;requestAnimationFrame(()=>window.scrollTo(0,scrolls.get(last)||0));});
})();
