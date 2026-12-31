'use strict';
const {Scheduler,Speedrun,encode,decode,formatTime,duration,DEFAULTS}=SlateCore;
const {STARTERS,SOLVERS,treePath,parseTree,buildDeck,coloring,referenceAnswers}=TrainerDeck;
let deck=null,cards={},entries={},STORAGE;
const $=id=>document.getElementById(id);
const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
const buttons=(element,items)=>{element.replaceChildren();for(const [label,action,cls] of items){let b=node('button',label,cls);b.type='button';b.addEventListener('click',action);element.append(b);}};
const BASE='slate-trainer:v2:'+location.pathname.replace(/index\.html$/,'').replace(/\/$/,'');
const solverStorage=solver=>solver==='olsen'?BASE:BASE+':'+solver;
let storageBlocked=false, scheduler;
let current=null,previous=null,feedback=null,view='train',customPoolExpanded=true;
let filter=['*','*','*','*','*'],selectedBrowser=null,swapTarget=null;
let run=null,runKeys=[],runTimer=null;
const PRACTICE_GUESSES=6, excludedPracticeSets=new Set(), excludedPracticeCards=new Set();
const PRACTICE_BONUSES=[-15,-15,-15,-5,5,15];
let practiceRound=null, practiceTimer=null, practiceStats;
let knownWords=new Set(),allowedWords=new Set(),dictionaryWords=null;
let referenceRequest;
let loadToken=0;
function getLocal(key){try{return localStorage.getItem(key);}catch{return null;}}
function putLocal(key,value){try{localStorage.setItem(key,value);return true;}catch{return false;}}
function loadReference(){
  referenceRequest ||= (async()=>{
    const response=await fetch('wordle_answers.txt',{cache:'no-cache'});
    if(!response.ok)throw Error('Could not load wordle_answers.txt.');
    const words=new Set((await response.text()).trim().toUpperCase().split(/\s+/));
    if([...words].some(word=>!/^[A-Z]{5}$/.test(word)))throw Error('Invalid Wordle answer list.');
    return words;
  })().catch(err=>{referenceRequest=null;throw err;});
  return referenceRequest;
}
function loadProgress(){
  storageBlocked=false;$('save-error').hidden=true;
  const storageSignature=deck.previousSignature??deck.signature;
  STORAGE=solverStorage(deck.solver)+':progress:'+deck.starter+':'+storageSignature;
  scheduler=null;
  try{
    let raw=localStorage.getItem(STORAGE);
    if(!raw&&deck.solver==='olsen'&&deck.starter==='SLATE'){
      const legacy=localStorage.getItem(BASE);
      try{if(legacy&&[deck.signature,storageSignature].includes(JSON.parse(legacy)?.deck))raw=legacy;}catch{}
    }
    if(raw){try{scheduler=new Scheduler(deck,JSON.parse(raw));}catch(err){storageBlocked=true;showError('Saved progress could not be read; it has not been overwritten. Import a valid backup in Settings. '+err.message);}}
  }catch(err){storageBlocked=true;showError('Browser storage is unavailable. Export progress manually in Settings.');}
  scheduler ||=new Scheduler(deck);
}
function activateDeck(next){
  deck=next;cards=deck.cards;entries={...cards};
  if(deck.solvedAnswer)entries['22222']={pattern:'22222',guess:'Solved',count:1,answers:[deck.solvedAnswer]};
  knownWords=new Set([deck.starter,...Object.values(cards).flatMap(c=>[c.guess,...c.answers])]);
  applyDictionary();loadProgress();
  resetPractice();
  loadPracticeStats();
  current=null;previous=null;feedback=null;filter=Array(5).fill('*');selectedBrowser=null;swapTarget=null;run=null;runKeys=[];view='train';customPoolExpanded=true;
  for(const id of ['search','transfer','transfer-feedback','weights-feedback','set-size-feedback'])$(id)[id==='search'||id==='transfer'?'value':'textContent']='';
  $('set-filter').value='all';$('status-filter').value='all';$('sort').value='freq';
  $('starter').value=deck.starter;
  $('solver').value=deck.solver;
  document.title=deck.starter+' · '+SOLVERS[deck.solver]+' — Wordle recall trainer';
  $('deck-missing').hidden=true;$('train').hidden=false;$('train-controls').hidden=false;$('main-nav').hidden=false;
  for(const b of document.querySelectorAll('nav button[data-view]'))b.disabled=false;
  updateNavigation();
  putLocal(BASE+':starter',deck.starter);
  putLocal(BASE+':solver',deck.solver);
  updateStats();if(!scheduler.seen.length&&scheduler.canIntroduce)readyToStart();else nextCard();
}
async function selectDeck(starter,solver){
  if(!STARTERS.includes(starter)||!Object.hasOwn(SOLVERS,solver))return;
  if(run&&!run.failed&&!run.completed&&!confirm('Abandon this speedrun?')){
    $('starter').value=deck.starter;$('solver').value=deck.solver;return;
  }
  if(scheduler&&current&&feedback?.hit&&!feedback.committed)commitRating('good');
  if(scheduler)save();
  hideHoverPreview();stopTimer();stopPracticeTimer();run=null;current=null;feedback=null;scheduler=null;deck=null;
  const token=++loadToken;
  const path=treePath(starter,solver);
  $('starter').value=starter;$('solver').value=solver;
  $('save-error').hidden=true;$('deck-missing').hidden=false;$('deck-message').textContent='Loading '+SOLVERS[solver]+' '+starter+'…';
  $('train-controls').hidden=true;$('main-nav').hidden=true;for(const v of document.querySelectorAll('.view'))v.hidden=true;
  for(const b of document.querySelectorAll('nav button[data-view]'))b.disabled=true;
  try{
    const answers=await loadReference();
    const res=await fetch(path,{cache:'no-cache'});
    if(!res.ok)throw Error('Tree file unavailable at '+path+'.');
    const next=await buildDeck(parseTree(await res.text()),starter,answers);
    if(token!==loadToken)return;
    activateDeck({...next,solver});
  }catch(err){
    if(token!==loadToken)return;
    $('deck-message').textContent='Cannot load '+SOLVERS[solver]+' '+starter+': '+err.message;
  }
}
for(const id of ['starter','solver'])$(id).addEventListener('change',()=>selectDeck($('starter').value,$('solver').value));
function showError(message){$('save-error').textContent=message;$('save-error').hidden=false;}
function save(force=false){
  if(!scheduler||storageBlocked&&!force)return false;
  try{localStorage.setItem(STORAGE,JSON.stringify(scheduler.export()));storageBlocked=false;$('save-error').hidden=true;return true;}
  catch(err){showError('Progress could not be saved on this browser. Export it in Settings before closing.');return false;}
}
function isValidWord(word){return /^[A-Z]{5}$/.test(word)&&allowedWords.has(word);}
function normalize(value){return value.toUpperCase().replace(/[^A-Z]/g,'').slice(0,5);}
function applyDictionary(){
  allowedWords=new Set([...(dictionaryWords||[]),...knownWords]);
  if(run)run.allowed=allowedWords;
}
async function initDictionary(){
  try{
    const res=await fetch('wordle_allowed.txt',{cache:'no-cache'});
    if(!res.ok)return;
    const words=new Set((await res.text()).toUpperCase().trim().split(/\s+/));
    const answers=await loadReference();
    if([...words].some(w=>!/^[A-Z]{5}$/.test(w))||[...answers].some(w=>!words.has(w)))return;
    dictionaryWords=words;
    applyDictionary();
  }catch{}
}
function board(el,pattern,compare=null,clicker=null){
  renderTiles(el,deck.starter,pattern,compare,clicker);
}
function renderTiles(el,word,pattern,compare=null,clicker=null){
  el.replaceChildren();el.setAttribute('aria-label',word+': '+[...pattern].map(c=>({'0':'gray','1':'yellow','2':'green','*':'any'}[c])).join(', '));
  [...word].forEach((letter,i)=>{
    const tile=node(clicker?'button':'span',letter,'tile'+(clicker?' clickable':'')+(compare&&compare[i]!==pattern[i]?' different':''));
    tile.dataset.color=pattern[i];if(clicker){tile.type='button';tile.title='Cycle color';tile.addEventListener('click',()=>clicker(i));}el.append(tile);
  });
}
function guessRow(word,pattern){
  const row=node('li'),tiles=node('span',undefined,'board');
  renderTiles(tiles,word,pattern);
  tiles.setAttribute('role','img');
  row.append(tiles);
  return row;
}
function renderSolverLine(element,answer,remainingByGuess=null){
  element.replaceChildren(...deck.lines[answer].map(({guess,pattern},index)=>{
    const row=guessRow(guess,pattern);
    if(pattern!=='22222'&&remainingByGuess)row.append(remainingIndicator(remainingByGuess[index]));
    return row;
  }));
}
let hoverPreviewAnchor=null;
const hoverPreview=$('hover-preview');
function hideHoverPreview(){
  if(!hoverPreviewAnchor)return;
  hoverPreviewAnchor.removeAttribute('aria-describedby');
  hoverPreviewAnchor=null;hoverPreview.hidden=true;
}
function positionHoverPreview(){
  if(!hoverPreviewAnchor)return;
  const margin=8,anchor=hoverPreviewAnchor.getBoundingClientRect();
  const list=hoverPreviewAnchor.parentElement.getBoundingClientRect();
  if(anchor.bottom<=Math.max(0,list.top)||anchor.top>=Math.min(window.innerHeight,list.bottom)){
    hideHoverPreview();return;
  }
  hoverPreview.style.maxHeight='';
  const below=window.innerHeight-anchor.bottom-margin,above=anchor.top-margin;
  const useBelow=below>=hoverPreview.offsetHeight||below>=above;
  hoverPreview.style.maxHeight=Math.max(0,useBelow?below:above)+'px';
  hoverPreview.style.top=(useBelow?anchor.bottom:anchor.top-hoverPreview.offsetHeight)+'px';
  hoverPreview.style.left=Math.max(margin,Math.min(anchor.left,window.innerWidth-hoverPreview.offsetWidth-margin))+'px';
}
function showHoverPreview(anchor,title,render){
  if(hoverPreviewAnchor!==anchor){
    hideHoverPreview();
    hoverPreviewAnchor=anchor;
    anchor.setAttribute('aria-describedby','hover-preview');
    const heading=$('hover-preview-title');
    heading.hidden=!title;heading.textContent=title??'';
    render();
    hoverPreview.hidden=false;
  }
  positionHoverPreview();
}
function leaveHoverPreview(event){
  const target=event.relatedTarget;
  if(target&&(hoverPreview.contains(target)||hoverPreviewAnchor?.contains(target)))return;
  hideHoverPreview();
}
hoverPreview.addEventListener('pointerleave',leaveHoverPreview);
document.addEventListener('pointerdown',event=>{
  if(hoverPreviewAnchor&&!hoverPreviewAnchor.contains(event.target)&&!hoverPreview.contains(event.target))hideHoverPreview();
});
document.addEventListener('keydown',event=>{if(event.key==='Escape')hideHoverPreview();});
window.addEventListener('scroll',event=>{if(event.target!==hoverPreview)positionHoverPreview();},true);
window.addEventListener('resize',positionHoverPreview);
function bindHoverPreview(anchor,title,render){
  anchor.tabIndex=0;
  const show=()=>showHoverPreview(anchor,title,render);
  anchor.addEventListener('pointerenter',event=>{if(event.pointerType!=='touch')show();});
  anchor.addEventListener('focus',show);
  anchor.addEventListener('click',show);
  anchor.addEventListener('pointerleave',leaveHoverPreview);
  anchor.addEventListener('blur',leaveHoverPreview);
}
function renderAnswers(element,answers){
  if(hoverPreviewAnchor&&element.contains(hoverPreviewAnchor))hideHoverPreview();
  element.replaceChildren(...answers.map(answer=>{
    const word=node('span',answer,'answer-word');
    bindHoverPreview(word,null,()=>{
      const board=$('solver-line-board');board.hidden=false;
      $('remaining-words').hidden=true;
      renderSolverLine(board,answer);
    });
    return word;
  }));
}
function remainingIndicator(words){
  const indicator=node('span',String(words.length),'remaining-count');
  const title=words.length+' '+(words.length===1?'word':'words')+' left';
  indicator.setAttribute('aria-label',title);
  bindHoverPreview(indicator,title,()=>{
    $('solver-line-board').hidden=true;
    const list=$('remaining-words');list.hidden=false;
    list.replaceChildren(...words.map(word=>node('li',word)));
  });
  return indicator;
}
function formatFrequency(count){return (100*count/deck.total).toFixed(2)+'%';}
function updateCustomPool(){
  const list=$('custom-sets');
  const expanded=scheduler.data.practice_scope==='custom'&&customPoolExpanded;
  $('custom-pool').hidden=!expanded;
  $('scope-custom').setAttribute('aria-expanded',String(expanded));
  while(list.children.length>scheduler.currentNumber)list.lastElementChild.remove();
  while(list.children.length<scheduler.currentNumber){
    const number=list.children.length+1,label=node('label'),checkbox=node('input');
    checkbox.type='checkbox';checkbox.value=String(number);
    label.append(checkbox,document.createTextNode('Set '+number));list.append(label);
  }
  for(const checkbox of list.querySelectorAll('input'))checkbox.checked=scheduler.data.practice_sets.includes(Number(checkbox.value));
}
function updateStats(){
  const count=scheduler.currentKeys.length,limit=scheduler.currentLimit,learned=scheduler.seen.filter(k=>scheduler.state(k).phase==='review');
  const due=scheduler.queues().due.length;
  const currentLearned=scheduler.currentKeys.filter(k=>scheduler.state(k).phase==='review').length;
  const coverage=100*learned.reduce((sum,k)=>sum+cards[k].count,0)/Object.values(cards).reduce((sum,c)=>sum+c.count,0);
  $('set-count').textContent='Set '+scheduler.currentNumber+': '+count+'/'+limit+' introduced · '+currentLearned+'/'+limit+' learned   •   '+due+' due';
  $('seen-count').textContent=scheduler.seen.length+'/'+Object.keys(cards).length+' introduced';
  $('learned-count').textContent=learned.length+' learned';
  $('coverage').textContent=coverage.toFixed(1)+'% weighted coverage';
  $('set-fill').style.width=coverage+'%';
  $('scope-current').textContent='Current set ('+count+')';$('scope-all').textContent='All seen ('+scheduler.seen.length+')';
  for(const scope of ['current','all','custom']){
    const active=scheduler.data.practice_scope===scope,button=$('scope-'+scope);
    button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
  }
  updateCustomPool();
  const noMoreSets=scheduler.data.unlocked_total===scheduler.keys.length, unlockControl=$('unlock-control');
  $('unlock').disabled=!scheduler.canUnlock;
  $('unlock-tooltip').textContent=scheduler.canUnlock?'':noMoreSets?'There are no more sets to unlock.':'Introduce every card in this set to unlock the next set.';
  if(scheduler.canUnlock){
    unlockControl.removeAttribute('tabindex');unlockControl.removeAttribute('role');
    unlockControl.removeAttribute('aria-label');unlockControl.removeAttribute('aria-describedby');
  }else{
    unlockControl.tabIndex=0;unlockControl.setAttribute('role','group');
    unlockControl.setAttribute('aria-label','Unlock next set');unlockControl.setAttribute('aria-describedby','unlock-tooltip');
  }
}
function showPrompt(focus){
  if(!current)return;
  $('start-practice').hidden=true;
  const {key,kind}=current;
  const state=scheduler.state(key);
  board($('board'),key);
  $('card-status').textContent=kind==='new'?'New card':kind==='due'?(state.phase==='review'?'Scheduled review':'Learning review'):'Continuous practice';
  $('prompt-title').hidden=true;
  $('guess-form').hidden=false;$('guess').disabled=false;$('guess').value='';
  $('train-guess-actions').hidden=false;
  renderTrainGuess();
  $('show-hint').hidden=!state.note;$('shown-hint').hidden=true;
  $('answer-status').textContent='';$('answer-status').className='';
  $('comparison').hidden=true;$('after-answer').hidden=true;$('possible-list').hidden=true;$('possible').textContent='View possible answers';
  if(focus&&view==='train')$('guess').focus();
}
function nextCard(focus=true){
  hideHoverPreview();
  $('start-practice').hidden=true;
  feedback=null;
  current=scheduler.choose(previous);
  if(!current){
    const emptySelection=scheduler.data.practice_scope==='custom'&&!scheduler.data.practice_sets.length;
    idlePrompt('',emptySelection?'Select at least one practice set.':'No cards available in this pool.');return;
  }
  if(current.kind==='new'){scheduler.introduce(current.key);save();}
  previous=current.key;showPrompt(focus);updateStats();
}
function idlePrompt(status,title){
  board($('board'),'*****');
  $('card-status').textContent=status;$('prompt-title').textContent=title;$('prompt-title').hidden=false;
  $('guess-form').hidden=true;$('after-answer').hidden=true;$('comparison').hidden=true;
  $('shown-hint').hidden=true;$('answer-status').textContent='';
}
function readyToStart(){
  idlePrompt('Set 1 · ready','Ready to start learning '+deck.starter+'?');
  $('start-practice').hidden=false;
}
$('start-practice').addEventListener('click',()=>nextCard());
function commitRating(rating){
  if(!current||!feedback||feedback.committed)return;
  scheduler.grade(current.key,rating,{ahead:current.kind==='ahead'});
  feedback.committed=true;save();updateStats();
}
function answer(word,reveal=false){
  if(!current||feedback)return;
  word=normalize(word);
  if(!reveal&&!isValidWord(word)){
    $('answer-status').textContent=dictionaryWords?'Invalid word':'Word not recognized. Only tree words are available right now.';
    $('answer-status').className='hint';
    $('guess').focus();$('guess').setSelectionRange(word.length,word.length);return;
  }
  const c=cards[current.key], hit=!reveal&&word===c.guess;feedback={hit,committed:false};
  $('guess').disabled=true;$('guess-form').hidden=reveal;
  $('train-guess-actions').hidden=true;
  $('answer-status').textContent=(hit?'Correct! ':reveal?'Revealed: ':'Incorrect. ') + c.guess;
  $('answer-status').className=hit?'correct':'wrong';
  $('answer-detail').textContent=c.count+' possible '+(c.count===1?'answer':'answers')+' · '+formatFrequency(c.count)+' of games';
  const comparison=$('comparison');comparison.replaceChildren();
  const matches=!hit&&!reveal?Object.values(cards).filter(other=>other.guess===word&&other.pattern!==current.key):[];
  if(matches.length){
    comparison.append(node('p',word+' is recommended for these other colorings:','sub'));
    for(const other of matches){const row=node('div',undefined,'comparison-row'),b=node('div',undefined,'board small');board(b,other.pattern,current.key);row.append(b);comparison.append(row);}
    comparison.hidden=false;
  }
  $('after-answer').hidden=false;$('possible-list').hidden=true;$('note').value=scheduler.state(current.key).note;
  renderAnswers($('possible-list'),c.answers);
  if(hit){
    const ahead=current.kind==='ahead',practiceOnly=scheduler.practiceOnly(current.key,ahead);
    if(practiceOnly){commitRating('good');buttons($('grade-buttons'),[['Next card ↵',nextCard,'primary']]);}
    else buttons($('grade-buttons'),['hard','good','easy'].map(r=>[r[0].toUpperCase()+r.slice(1)+' · '+duration(scheduler.grade(current.key,r,{ahead,commit:false}).delay),()=>{commitRating(r);nextCard();},r==='good'?'primary':'']));
  }else{commitRating('again');buttons($('grade-buttons'),[['Next card ↵',nextCard,'primary']]);}
  $('grade-buttons').querySelector('button.primary')?.focus();
  updateStats();
}
function renderEntryTiles(inputId,tilesId){
  const draft=$(inputId).value,tiles=$(tilesId);
  renderTiles(tiles,draft.padEnd(5,' '),'*****');
  [...tiles.children].forEach((tile,index)=>{if(index<draft.length)tile.dataset.filled='';});
}
const renderTrainGuess=()=>renderEntryTiles('guess','train-guess-tiles');
const renderRunGuess=()=>renderEntryTiles('run-guess','run-guess-tiles');
$('train-guess-tiles').addEventListener('click',()=>{if(current&&!feedback)$('guess').focus();});
$('guess').addEventListener('input',e=>{e.target.value=normalize(e.target.value);renderTrainGuess();});
$('guess-form').addEventListener('submit',e=>{e.preventDefault();answer($('guess').value);});
$('reveal').addEventListener('click',()=>answer('',true));
$('show-hint').addEventListener('click',()=>{$('shown-hint').textContent=scheduler.state(current.key).note;$('shown-hint').hidden=false;});
$('possible').addEventListener('click',()=>{$('possible-list').hidden=!$('possible-list').hidden;$('possible').textContent=$('possible-list').hidden?'View possible answers':'Hide possible answers';});
$('note').addEventListener('input',()=>{if(current){scheduler.note(current.key,$('note').value);save();}});
function changeScope(scope,sets){
  scheduler.scope(scope,sets);save();updateStats();
  if(!feedback&&current&&!scheduler.practiceKeys.includes(current.key))nextCard(false);
  else if(!current){
    if(!scheduler.seen.length&&scheduler.canIntroduce)readyToStart();else nextCard(false);
  }
}
for(const scope of ['current','all'])$('scope-'+scope).addEventListener('click',()=>changeScope(scope));
$('scope-custom').addEventListener('click',()=>{
  if(scheduler.data.practice_scope==='custom'){
    customPoolExpanded=!customPoolExpanded;updateCustomPool();return;
  }
  customPoolExpanded=true;changeScope('custom');
});
$('custom-sets').addEventListener('change',()=>{
  const sets=[...$('custom-sets').querySelectorAll('input:checked')].map(checkbox=>Number(checkbox.value));
  changeScope('custom',sets);
});
$('unlock').addEventListener('click',()=>{
  if(!scheduler.canUnlock||!confirm('Are you sure you want to unlock Set '+(scheduler.currentNumber+1)+'?'))return;
  if(!scheduler.unlock())return;
  save();updateStats();if(!current)nextCard();
});
document.addEventListener('keydown',e=>{
  if(view!=='train'||e.key!=='Enter'||!feedback||['TEXTAREA','INPUT','BUTTON','SELECT'].includes(document.activeElement?.tagName)||
     document.activeElement?.classList.contains('answer-word'))return;
  e.preventDefault();if(!feedback.committed)commitRating('good');nextCard();
});
window.addEventListener('pagehide',()=>{if(current&&feedback?.hit&&!feedback.committed)commitRating('good');});

function status(k){if(k==='22222')return 'Solved';const s=scheduler.state(k);return !s.first_seen?'Unseen':s.phase==='review'?'Learned':'Seen';}

function option(el,val,label){const o=node('option',label);o.value=val;el.append(o);}
function renderBrowser(){
  const setPicker=$('set-filter'),old=setPicker.value, assignments=scheduler.assignments;
  setPicker.replaceChildren();option(setPicker,'all','All sets');
  for(let i=1;i<=scheduler.currentNumber;i++)option(setPicker,String(i),'Set '+i);
  option(setPicker,'unassigned','Unassigned');setPicker.value=[...setPicker.options].some(o=>o.value===old)?old:'all';
  board($('filter-tiles'),filter.join(''),null,i=>{const cycle=['*','0','1','2'];filter[i]=cycle[(cycle.indexOf(filter[i])+1)%4];renderBrowser();});
  const q=$('search').value.trim().toUpperCase(), f=$('status-filter').value, group=setPicker.value, sort=$('sort').value;
  let rows=Object.values(entries).filter(c=>{
    const st=status(c.pattern), n=assignments[c.pattern];
    return (!q||c.pattern.includes(q)||c.guess.toUpperCase().includes(q)||
       c.answers.some(w=>w.includes(q))||scheduler.state(c.pattern).note.toUpperCase().includes(q))&&
       filter.every((v,i)=>v==='*'||c.pattern[i]===v)&&
       (f==='all'||f==='seen'&&['Seen','Learned'].includes(st)||f==='learned'&&st==='Learned'||f==='learning'&&st==='Seen'||f==='unseen'&&st==='Unseen')&&
       (group==='all'||group==='unassigned'&&!n||String(n)===group);
  });
  rows.sort((a,b)=>({freq:b.count-a.count,rare:a.count-b.count,pattern:a.pattern.localeCompare(b.pattern),guess:a.guess.localeCompare(b.guess),set:(assignments[a.pattern]||999)-(assignments[b.pattern]||999)||b.count-a.count}[sort])||a.pattern.localeCompare(b.pattern));
  $('browser-summary').textContent=rows.length+' colorings · '+rows.reduce((s,c)=>s+c.count,0).toLocaleString()+' answers · '+formatFrequency(rows.reduce((s,c)=>s+c.count,0))+' of games';
  if(!rows.some(c=>c.pattern===selectedBrowser))selectedBrowser=rows.length===1?rows[0].pattern:null;
  const tbody=$('browser-rows');tbody.replaceChildren();
  for(const c of rows){
    const tr=node('tr');tr.tabIndex=0;tr.classList.toggle('selected',c.pattern===selectedBrowser);tr.dataset.pattern=c.pattern;
    const td=node('td'),b=node('div',undefined,'board small');board(b,c.pattern);td.append(b);tr.append(td);
    for(const t of [c.guess,c.count,formatFrequency(c.count),status(c.pattern),assignments[c.pattern]??'—'])tr.append(node('td',String(t)));
    const choose=()=>{selectedBrowser=c.pattern;for(const r of tbody.rows)r.classList.toggle('selected',r.dataset.pattern===selectedBrowser);renderBrowserDetail();};
    tr.addEventListener('click',choose);tr.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choose();}});tbody.append(tr);
  }
  renderBrowserDetail();
}
function renderBrowserDetail(){
  hideHoverPreview();
  const el=$('browser-detail');el.hidden=!selectedBrowser;if(!selectedBrowser)return;
  const c=entries[selectedBrowser],set=scheduler.assignments[selectedBrowser],st=status(selectedBrowser);
  $('browser-detail-title').textContent=c.guess+' · '+c.count+' possible answers'+(set?' · Set '+set:'');
  $('browser-hint').textContent=scheduler.state(c.pattern).note||'';
  renderAnswers($('browser-answers'),c.answers);
  $('change-set').disabled=!set||scheduler.sets.length<2;
}
for(const name of ['search','set-filter','status-filter','sort'])$(name).addEventListener(name==='search'?'input':'change',renderBrowser);
$('gray-filter').addEventListener('click',()=>{filter=Array(5).fill('0');renderBrowser();});$('clear-filter').addEventListener('click',()=>{filter=Array(5).fill('*');renderBrowser();});
$('change-set').addEventListener('click',()=>{
  const source=selectedBrowser,set=scheduler.assignments[source];if(!set)return;
  $('swap-source').textContent=cards[source].guess+' · currently Set '+set;
  board($('swap-source-board'),source);
  const dest=$('swap-destination');dest.replaceChildren();
  scheduler.sets.forEach((keys,i)=>{if(i+1!==set&&keys.length)option(dest,String(i+1),'Set '+(i+1));});
  renderSwap();$('swap-dialog').showModal();
});
function renderSwap(){
  swapTarget=null;$('confirm-swap').disabled=true;const list=$('swap-candidates');list.replaceChildren();
  const set=Number($('swap-destination').value);
  for(const k of scheduler.sets[set-1]||[]){
    const b=node('button',undefined,'swap-choice'),tiles=node('div',undefined,'board small');b.type='button';board(tiles,k);b.append(tiles,node('strong',cards[k].guess),node('span',status(k)));
    b.addEventListener('click',()=>{swapTarget=k;for(const c of list.children)c.classList.toggle('active',c===b);$('confirm-swap').disabled=false;});list.append(b);
  }
}
$('swap-destination').addEventListener('change',renderSwap);
$('confirm-swap').addEventListener('click',()=>{
  if(!swapTarget||!selectedBrowser)return;
  try{const dest=scheduler.assignments[swapTarget];scheduler.swap(selectedBrowser,swapTarget);save();$('swap-dialog').close();if($('set-filter').value!=='all')$('set-filter').value=String(dest);renderBrowser();updateStats();}
  catch(err){alert(err.message);}
});

function resetPractice(){
  stopPracticeTimer();
  practiceRound=null;
  excludedPracticeSets.clear();excludedPracticeCards.clear();
  $('practice-status').value='seen';
}
function practiceCandidates(){
  const learnedOnly=$('practice-status').value==='learned';
  return scheduler.sets.flatMap((group,index)=>{
    const set=index+1;
    if(excludedPracticeSets.has(set))return [];
    return group.filter(key=>!learnedOnly||scheduler.state(key).phase==='review').map(key=>({key,set}));
  });
}
function practiceSelection(){
  if($('practice-status').value==='all')return {selected:[],answers:[...referenceAnswers(deck)],fullPool:true};
  const selected=practiceCandidates().filter(({key})=>!excludedPracticeCards.has(key));
  const answers=[...new Set(selected.flatMap(({key})=>cards[key].answers))];
  return {selected,answers};
}
function updatePracticeSummary(){
  const {selected,answers,fullPool}=practiceSelection();
  $('practice-start').disabled=!answers.length;
  if(fullPool){
    $('practice-summary').textContent=answers.length+' possible answers';
    return;
  }
  $('practice-summary').textContent=answers.length
    ?selected.length+' '+(selected.length===1?'coloring':'colorings')+' · '+answers.length+' possible '+(answers.length===1?'answer':'answers')
    :!scheduler.seen.length?'See a card in Train to start building your practice pool.':'Select a coloring from the chosen sets and status.';
}
function renderPracticeCards(){
  const fullPool=$('practice-status').value==='all';
  const list=$('practice-cards'),candidates=fullPool?[]:practiceCandidates();
  $('practice-set-options').hidden=fullPool;
  list.replaceChildren();
  $('practice-card-options').hidden=!candidates.length;
  for(const {key,set} of candidates){
    const label=node('label'),checkbox=node('input'),tiles=node('span',undefined,'board small');
    checkbox.type='checkbox';checkbox.value=key;checkbox.checked=!excludedPracticeCards.has(key);
    board(tiles,key);
    const count=cards[key].count;
    const detail='Set '+set+' · '+status(key)+' · '+count+' '+(count===1?'answer':'answers');
    checkbox.setAttribute('aria-label',tiles.getAttribute('aria-label')+' · '+detail);
    tiles.setAttribute('aria-hidden','true');
    label.append(checkbox,tiles,node('span',detail,'muted'));list.append(label);
  }
  updatePracticeSummary();
}
function renderPractice(){
  renderPracticeStats();
  $('practice-setup').hidden=!!practiceRound;
  $('practice-game').hidden=!practiceRound;
  if(practiceRound){renderPracticeRound();return;}
  const list=$('practice-sets');list.replaceChildren();
  for(const index of scheduler.sets.keys()){
    const set=index+1,label=node('label'),checkbox=node('input');
    checkbox.type='checkbox';checkbox.value=String(set);checkbox.checked=!excludedPracticeSets.has(set);
    label.append(checkbox,document.createTextNode('Set '+set));list.append(label);
  }
  renderPracticeCards();
}
$('practice-status').addEventListener('change',renderPracticeCards);
$('practice-sets').addEventListener('change',e=>{
  const set=Number(e.target.value);
  if(e.target.checked)excludedPracticeSets.delete(set);else excludedPracticeSets.add(set);
  renderPracticeCards();
});
$('practice-cards').addEventListener('change',e=>{
  if(e.target.checked)excludedPracticeCards.delete(e.target.value);else excludedPracticeCards.add(e.target.value);
  updatePracticeSummary();
});
function selectShownPracticeCards(checked){
  for(const checkbox of $('practice-cards').querySelectorAll('input')){
    checkbox.checked=checked;
    if(checked)excludedPracticeCards.delete(checkbox.value);else excludedPracticeCards.add(checkbox.value);
  }
  updatePracticeSummary();
}
$('practice-select-all').addEventListener('click',()=>selectShownPracticeCards(true));
$('practice-clear').addEventListener('click',()=>selectShownPracticeCards(false));
function practiceTime(seconds){
  const prefix=seconds<0&&Math.round(Math.abs(seconds)*100)>0?'−':'';
  return prefix+formatTime(Math.abs(seconds)).replace(/^0(?=\d:)/,'');
}
function signedSeconds(seconds){return (seconds<0?'−':seconds>0?'+':'')+Math.abs(seconds).toFixed(1)+'s';}
const emptyPracticeStats=()=>({games:0,seconds:0,adjustment:0,guesses:0});
function loadPracticeStats(){
  practiceStats=emptyPracticeStats();
  try{
    const saved=JSON.parse(getLocal(STORAGE+':practice'));
    if(saved&&Number.isSafeInteger(saved.games)&&saved.games>0&&Number.isFinite(saved.seconds)&&saved.seconds>=0&&
      Number.isFinite(saved.adjustment)&&Number.isSafeInteger(saved.guesses)&&saved.guesses>=saved.games)practiceStats=saved;
  }catch{/* Start with empty statistics if the saved totals cannot be read. */}
}
function renderPracticeStats(){
  const {games,seconds,adjustment,guesses}=practiceStats;
  const average=$('practice-average');
  average.replaceChildren();
  if(!games)average.textContent='Complete a practice game to see your averages.';
  else average.append(document.createTextNode('Average time across '+games+' practice '+(games===1?'game is ':'games is ')),
    node('strong',practiceTime((seconds+adjustment)/games)),document.createTextNode(' (with bonuses and penalties)'));
  $('practice-raw').textContent=games?practiceTime(seconds/games):'—';
  $('practice-adjustment').textContent=games?signedSeconds(adjustment/games):'—';
  $('practice-average-guesses').textContent=games?(guesses/games).toFixed(2):'—';
  $('practice-clear-stats').disabled=!games;
}
$('practice-clear-stats').addEventListener('click',()=>{
  if(!practiceStats.games||!confirm('Clear practice statistics for '+deck.starter+' · '+SOLVERS[deck.solver]+'?'))return;
  practiceStats=emptyPracticeStats();
  if(!putLocal(STORAGE+':practice',JSON.stringify(practiceStats)))showError('Practice statistics were cleared for this session. Browser storage could not save the reset.');
  renderPracticeStats();
});
function stopPracticeTimer(){
  if(practiceTimer!==null){cancelAnimationFrame(practiceTimer);practiceTimer=null;}
}
function tickPracticeTimer(){
  const {started,finished}=practiceRound;
  $('practice-timer').textContent=practiceTime(((finished??performance.now())-started)/1000);
  practiceTimer=finished===null?requestAnimationFrame(tickPracticeTimer):null;
}
function practiceRemainingByGuess(line){
  let remaining=[...practiceRound.pool].sort();
  return line.map(({guess,pattern})=>{
    remaining=remaining.filter(word=>coloring(guess,word)===pattern);
    return remaining;
  });
}
function nextPracticeGuess(){
  if(!practiceRound||practiceRound.finished!==null)return null;
  const {answer,guesses}=practiceRound,steps=deck.lines[answer];
  if(!guesses.every((guess,index)=>guess===steps[index]?.guess))return null;
  return steps[guesses.length]?.guess??null;
}
function renderPracticeBoard(){
  const history=$('practice-history'),{answer,guesses,recommended,finished,hint,hintedGuesses}=practiceRound;
  const openerMatched=guesses[0]===deck.starter;
  const line=guesses.map(guess=>({guess,pattern:coloring(guess,answer)}));
  const remainingByGuess=finished===null?null:practiceRemainingByGuess(line);
  const draft=$('practice-guess').value;
  const draftWithHint=(draft+(hint??'').slice(draft.length)).padEnd(5,' ');
  history.replaceChildren();
  const colors=new Map();
  for(let index=0;index<PRACTICE_GUESSES;index++){
    const word=guesses[index],active=index===guesses.length&&finished===null;
    const pattern=line[index]?.pattern??'*****';
    const row=guessRow(word??(active?draftWithHint:'     '),pattern);
    if(word){
      [...word].forEach((letter,i)=>{if(pattern[i]>(colors.get(letter)??''))colors.set(letter,pattern[i]);});
    }else{
      row.setAttribute('aria-hidden','true');
      if(active){
        [...row.firstElementChild.children].forEach((tile,i)=>{
          if(i<draft.length)tile.dataset.filled='';
          else if(hint)tile.dataset.hint='';
        });
      }
    }
    const markOpener=index===0&&openerMatched;
    const markSecond=index===1&&word&&recommended&&openerMatched;
    const usedHint=hintedGuesses.has(index);
    if(usedHint||markOpener||markSecond){
      const matched=markOpener||word===recommended;
      const mark=node('span',usedHint?'':matched?'✓':'✕','practice-guess-mark'+(usedHint?' hint-used':matched?' correct':' wrong'));
      const label=usedHint?'Hint used':markOpener?'Matched the selected opener':matched?'Matched the recommended second guess':'Missed the recommended second guess';
      mark.setAttribute('role','img');mark.setAttribute('aria-label',label);mark.title=label;row.append(mark);
    }
    if(word&&pattern!=='22222'&&remainingByGuess)row.append(remainingIndicator(remainingByGuess[index]));
    history.append(row);
  }
  for(const [letter,key] of practiceKeys){
    if(letter.length===1)key.dataset.color=colors.get(letter)??'';
    key.disabled=practiceRound.finished!==null;
  }
}
function renderPracticeRound(){
  hideHoverPreview();
  const {answer,guesses,finished,adjustment,recommended}=practiceRound;
  const won=guesses.at(-1)===answer;
  renderPracticeBoard();stopPracticeTimer();tickPracticeTimer();
  const result=$('practice-result');
  const done=finished!==null;
  $('practice-history-heading').hidden=!done;
  $('practice-line').hidden=!done;
  if(done){
    renderSolverLine($('practice-line-board'),answer,practiceRemainingByGuess(deck.lines[answer]));
    const raw=(finished-practiceRound.started)/1000;
    result.textContent=(won?'Solved in '+guesses.length+' '+(guesses.length===1?'guess.':'guesses.'):'The answer was '+answer+'.')+
      ' Adjusted time '+practiceTime(raw+adjustment)+' ('+signedSeconds(adjustment)+').';
  }else{
    result.textContent='';
    $('practice-line-board').replaceChildren();
  }
  const recommendation=$('practice-recommendation');
  recommendation.hidden=!done||!recommended||guesses[0]!==deck.starter||guesses[1]===recommended;
  recommendation.replaceChildren();
  if(!recommendation.hidden)recommendation.append(document.createTextNode('The recommended second guess was '),node('strong',recommended),document.createTextNode('.'));
  result.className=won?'correct':done?'wrong':'sub';
  $('practice-form').hidden=done;$('practice-again').hidden=!done;
  const reveal=$('practice-reveal-next');reveal.hidden=done;reveal.disabled=!nextPracticeGuess();
  $('practice-change').textContent=done?'Change pool':'End round and change pool';
  if(done)$('practice-again').focus();else $('practice-guess').focus();
}
function startPracticeRound(){
  const {answers}=practiceSelection();if(!answers.length)return;
  const answer=answers[Math.floor(Math.random()*answers.length)];
  const recommended=deck.lines[answer][1]?.guess;
  practiceRound={answer,pool:answers,recommended,guesses:[],hintedGuesses:new Set(),started:performance.now(),finished:null,adjustment:0};
  $('practice-guess').value='';$('practice-hint-status').textContent='';renderPractice();
}
for(const id of ['practice-start','practice-again'])$(id).addEventListener('click',startPracticeRound);
$('practice-reveal-next').addEventListener('click',()=>{
  const hint=nextPracticeGuess();if(!hint)return;
  practiceRound.hint=hint;
  $('practice-hint-status').textContent='Next optimal guess '+hint;
  renderPracticeBoard();$('practice-guess').focus();
});
$('practice-change').addEventListener('click',()=>{stopPracticeTimer();practiceRound=null;renderPractice();$('practice-status').focus();});
$('practice-history').addEventListener('click',()=>{if(practiceRound.finished===null)$('practice-guess').focus();});
$('practice-guess').addEventListener('input',e=>{e.target.value=normalize(e.target.value);renderPracticeBoard();});
function editGuess(inputId,formId,key,render){
  if(key==='Enter'){$(formId).requestSubmit();return;}
  const input=$(inputId);
  input.value=key==='Backspace'?input.value.slice(0,-1):normalize(input.value+key);
  input.setSelectionRange(input.value.length,input.value.length);
  render();
}
function editPracticeGuess(key){
  if(!practiceRound||practiceRound.finished!==null)return;
  editGuess('practice-guess','practice-form',key,renderPracticeBoard);
}
function activeGuessEntry(){
  if(view==='train'&&current&&!feedback&&!$('guess-form').hidden){
    return {inputId:'guess',formId:'guess-form',render:renderTrainGuess};
  }
  if(view==='practice'&&practiceRound&&practiceRound.finished===null){
    return {inputId:'practice-guess',formId:'practice-form',render:renderPracticeBoard};
  }
  if(view==='speed'&&run&&!run.failed&&!run.completed){
    return {inputId:'run-guess',formId:'run-form',render:renderRunGuess};
  }
  return null;
}
const editableTarget='input,textarea,select,[contenteditable]:not([contenteditable="false"]),dialog[open]';
document.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.isComposing||event.ctrlKey||event.altKey||event.metaKey)return;
  if(!/^[a-z]$/i.test(event.key)&&event.key!=='Backspace'&&event.key!=='Enter')return;
  const entry=activeGuessEntry();if(!entry)return;
  const input=$(entry.inputId),target=event.target;
  if(target===input&&event.key!=='Backspace')return;
  if(target!==input&&target.closest?.(editableTarget))return;
  if(event.key==='Enter'&&target.closest?.('button,a,[role="button"],[tabindex]'))return;
  event.preventDefault();input.focus();editGuess(entry.inputId,entry.formId,event.key,entry.render);
});
document.addEventListener('paste',event=>{
  if(event.defaultPrevented||event.target.closest?.(editableTarget))return;
  const entry=activeGuessEntry();if(!entry)return;
  const text=event.clipboardData?.getData('text');if(!text)return;
  const input=$(entry.inputId);
  event.preventDefault();input.focus();input.value=normalize(input.value+text);entry.render();
});
function buildGuessKeyboard(element,onKey){
  const keys=new Map();
  for(const letters of [[...'QWERTYUIOP'],[...'ASDFGHJKL'],['Enter',...'ZXCVBNM','Backspace']]){
    const row=node('div',undefined,'practice-key-row');
    for(const letter of letters){
      const key=node('button',letter==='Backspace'?'⌫':letter);key.type='button';key.dataset.key=letter;
      key.setAttribute('aria-label',letter);row.append(key);keys.set(letter,key);
      key.addEventListener('pointerdown',e=>e.preventDefault());
      key.addEventListener('click',()=>onKey(letter));
    }
    element.append(row);
  }
  return keys;
}
const practiceKeys=buildGuessKeyboard($('practice-keyboard'),editPracticeGuess);
$('practice-form').addEventListener('submit',e=>{
  e.preventDefault();
  if(!practiceRound||$('practice-form').hidden)return;
  const input=$('practice-guess'),guess=normalize(input.value);
  if(!isValidWord(guess)){
    $('practice-result').textContent='Invalid word';$('practice-result').className='hint';
    input.focus();input.setSelectionRange(input.value.length,input.value.length);return;
  }
  const {answer,guesses,started}=practiceRound;
  if(practiceRound.hint)practiceRound.hintedGuesses.add(guesses.length);
  guesses.push(guess);input.value='';practiceRound.hint=null;$('practice-hint-status').textContent='';
  if(guess===answer||guesses.length===PRACTICE_GUESSES){
    practiceRound.finished=performance.now();
    practiceRound.adjustment=guess===answer?PRACTICE_BONUSES[guesses.length-1]:60;
    practiceStats.games++;
    practiceStats.seconds+=(practiceRound.finished-started)/1000;
    practiceStats.adjustment+=practiceRound.adjustment;
    practiceStats.guesses+=guesses.length;
    putLocal(STORAGE+':practice',JSON.stringify(practiceStats));
    renderPracticeStats();
  }
  renderPracticeRound();
});

function renderSpeed(){
  $('speed-setup').hidden=false;$('speed-active').hidden=true;stopTimer();run=null;
  const tbody=$('speed-sets');tbody.replaceChildren();let cumulative=[];
  scheduler.sets.forEach((group,i)=>{
    const tr=node('tr'),td=node('td'),label=node('label'),cb=node('input');cb.type='checkbox';cb.checked=true;cb.value=String(i);cb.addEventListener('change',updateSpeedSelection);label.append(cb,document.createTextNode('Set '+(i+1)));td.append(label);tr.append(td);
    cumulative.push(...group);for(const value of [group.length,formatTime(scheduler.best(group)),formatTime(scheduler.best(cumulative))])tr.append(node('td',String(value)));tbody.append(tr);
  });updateSpeedSelection();
}
function selectedRunKeys(){return [...$('speed-sets').querySelectorAll('input:checked')].flatMap(e=>scheduler.sets[Number(e.value)]||[]);}
function updateSpeedSelection(){
  const keys=selectedRunKeys();
  $('start-run').disabled=!keys.length;
  $('speed-summary').textContent=keys.length?keys.length+' cards selected · PB '+formatTime(scheduler.best(keys)):'Select at least one introduced set.';
}
$('select-all').addEventListener('click',()=>{for(const b of $('speed-sets').querySelectorAll('input'))b.checked=true;updateSpeedSelection();});$('select-none').addEventListener('click',()=>{for(const b of $('speed-sets').querySelectorAll('input'))b.checked=false;updateSpeedSelection();});
function stopTimer(){if(runTimer!==null){cancelAnimationFrame(runTimer);runTimer=null;}}
function animateTimer(){if(run){$('timer').textContent=formatTime(run.elapsed);if(!run.failed&&!run.completed)runTimer=requestAnimationFrame(animateTimer);}}
function runPrompt(){board($('run-board'),run.current);$('run-progress').textContent=run.index+' / '+run.keys.length+' correct';$('run-guess').value='';renderRunGuess();$('run-guess').focus();}
function startRun(keys){
  runKeys=keys.slice();run=new Speedrun(runKeys,cards,allowedWords);$('speed-setup').hidden=true;$('speed-active').hidden=false;
  $('run-guess').disabled=false;$('run-submit').hidden=false;$('restart-run').hidden=true;$('run-status').textContent='';$('run-status').className='';
  stopTimer();runPrompt();animateTimer();
}
$('start-run').addEventListener('click',()=>startRun(selectedRunKeys()));$('restart-run').addEventListener('click',()=>startRun(runKeys));
$('back-speed').addEventListener('click',()=>{if(run&&!run.failed&&!run.completed&&!confirm('Abandon this speedrun?'))return;renderSpeed();});
$('run-guess-tiles').addEventListener('click',()=>{if(run&&!run.failed&&!run.completed)$('run-guess').focus();});
$('run-guess').addEventListener('input',e=>{e.target.value=normalize(e.target.value);renderRunGuess();});
$('run-form').addEventListener('submit',e=>{
  e.preventDefault();if(!run)return;const guess=$('run-guess').value,key=run.current,result=run.submit(guess);
  if(result==='invalid'){$('run-status').textContent=dictionaryWords?'Invalid word':'Unknown word. The timer keeps running.';$('run-status').className='hint';const input=$('run-guess');input.focus();input.setSelectionRange(input.value.length,input.value.length);return;}
  if(result==='correct'){$('run-status').textContent='';runPrompt();return;}
  if(result==='finished')return;
  stopTimer();$('timer').textContent=formatTime(run.elapsed);$('run-guess').disabled=true;$('run-submit').hidden=true;$('restart-run').hidden=false;
  if(result==='wrong'){$('run-status').textContent='Run failed. Expected '+cards[key].guess+'. Restart from the beginning.';$('run-status').className='wrong';}
  else{const r=scheduler.recordRun(run.keys,run.elapsed);save();$('run-progress').textContent=run.keys.length+' / '+run.keys.length+' correct';$('run-status').textContent='Perfect run! '+(r.record?'New personal best. ':'')+'PB '+formatTime(r.best);$('run-status').className='correct';}
});
function renderSettings(){
  const settings=scheduler.data.web_settings;
  $('set-size').max=scheduler.keys.length;$('set-size').value=scheduler.data.set_size;
  $('new-mode').value=settings.newMode;$('new-power').value=settings.newPower;$('review-power').value=settings.reviewPower;
  renderWeightPreview();
}
function draftWeights(){
  const newMode=$('new-mode').value;
  const newPower=newMode==='weighted'?$('new-power').valueAsNumber:scheduler.data.web_settings.newPower;
  return {newMode,newPower,reviewPower:$('review-power').valueAsNumber};
}
function showWeights(element,keys,getWeight){
  const top=keys.map(key=>({key,weight:getWeight(key)})).sort((a,b)=>b.weight-a.weight||a.key.localeCompare(b.key)).slice(0,10);
  const max=top[0]?.weight||1;
  element.replaceChildren();
  for(const {key,weight} of top){
    const row=node('div',undefined,'preview-item'),bar=node('div',undefined,'preview-bar'),fill=node('span');
    fill.style.width=(100*(weight/max))+'%';bar.append(fill);
    const value=weight.toLocaleString(undefined,{maximumSignificantDigits:3});
    row.append(node('span',cards[key].guess+' · '+cards[key].count),bar,node('strong',value));element.append(row);
  }
  if(!top.length)element.append(node('p','All cards introduced.','muted'));
}
function renderWeightPreview(){
  $('new-power').disabled=$('new-mode').value!=='weighted';
  const newPreview=$('weight-preview'),reviewPreview=$('review-preview');
  try{
    const settings=scheduler.validateSettings(draftWeights());
    showWeights(newPreview,scheduler.queues().unseen,key=>scheduler.newWeight(key,settings));
    showWeights(reviewPreview,scheduler.keys,key=>scheduler.reviewWeight(key,settings.reviewPower));
    $('weights-feedback').textContent='';
  }catch(err){
    newPreview.replaceChildren();reviewPreview.replaceChildren();$('weights-feedback').textContent=err.message;
  }
}
$('set-size-form').addEventListener('submit',e=>{
  e.preventDefault();
  try{
    scheduler.setSize($('set-size').valueAsNumber);save();updateStats();$('set-size-feedback').textContent='Set size saved.';
  }catch(err){$('set-size-feedback').textContent=err.message;}
});
$('weights-form').addEventListener('input',renderWeightPreview);
$('weights-form').addEventListener('submit',e=>{e.preventDefault();try{scheduler.setSettings(draftWeights());$('new-power').value=scheduler.data.web_settings.newPower;save();renderWeightPreview();$('weights-feedback').textContent='Settings saved.';}catch(err){$('weights-feedback').textContent=err.message;}});
$('reset-weights').addEventListener('click',()=>{scheduler.setSettings(DEFAULTS);save();renderSettings();$('weights-feedback').textContent='Default weights restored.';});
const progressBackup=()=>({...scheduler.export(),solver:deck.solver});
$('copy-progress').addEventListener('click',async()=>{
  const value=encode(progressBackup());$('transfer').value=value;
  try{await navigator.clipboard.writeText(value);$('transfer-feedback').textContent='Base64 export copied.';}catch{$('transfer').focus();$('transfer').select();$('transfer-feedback').textContent='Export selected — copy it manually.';}
});
$('export-json').addEventListener('click',()=>{const blob=new Blob([JSON.stringify(progressBackup(),null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=node('a');a.href=url;a.download=deck.starter.toLowerCase()+'_'+deck.solver+'_progress.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
function importProgress(text){
  try{
    const backup=decode(text);
    if((backup?.solver??'olsen')!==deck.solver)throw Error('Select the solver used to create this backup.');
    const candidate=new Scheduler(deck,backup);if(!confirm('Replace current progress with this backup ('+candidate.seen.length+' introduced cards)? Export the current progress first if needed.'))return;
    scheduler=candidate;resetPractice();save(true);current=null;previous=null;feedback=null;selectedBrowser=null;updateStats();renderSettings();$('transfer-feedback').textContent='Imported '+candidate.seen.length+' introduced cards successfully. Continue in Train.';
  }catch(err){$('transfer-feedback').textContent='Import failed: '+err.message;}
}
$('import-progress').addEventListener('click',()=>importProgress($('transfer').value));
$('import-file').addEventListener('change',async e=>{if(e.target.files[0]){const active=scheduler,text=await e.target.files[0].text();if(active===scheduler)importProgress(text);}e.target.value='';});
function updateNavigation(){
  for(const button of document.querySelectorAll('nav button[data-view]')){
    const active=button.dataset.view===view;
    button.classList.toggle('active',active);
    button.setAttribute('aria-current',String(active));
  }
}
function switchView(target){
  if(!scheduler||target===view)return;
  if(view==='speed'&&run&&!run.failed&&!run.completed){if(!confirm('Abandon this speedrun?'))return;stopTimer();run=null;}
  if(view==='practice')stopPracticeTimer();
  hideHoverPreview();
  view=target;$('train-controls').hidden=target!=='train';updateNavigation();
  for(const section of document.querySelectorAll('.view'))section.hidden=section.id!==target;
  if(target==='train'){
    if(!current){if(!scheduler.seen.length&&scheduler.canIntroduce)readyToStart();else nextCard();}
    else if(!feedback&&scheduler.data.practice_scope==='custom'&&!scheduler.practiceKeys.includes(current.key))nextCard();
    updateStats();if(current&&!feedback)$('guess').focus();
  }
  else if(target==='browse')renderBrowser();
  else if(target==='practice')renderPractice();
  else if(target==='speed')renderSpeed();
  else if(target==='settings')renderSettings();
}
for(const b of document.querySelectorAll('nav button[data-view]'))b.addEventListener('click',()=>switchView(b.dataset.view));
const savedStarter=getLocal(BASE+':starter'),savedSolver=getLocal(BASE+':solver');
selectDeck(STARTERS.includes(savedStarter)?savedStarter:'SALET',Object.hasOwn(SOLVERS,savedSolver)?savedSolver:'wordybot');
initDictionary();
