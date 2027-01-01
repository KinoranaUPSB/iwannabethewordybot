'use strict';
const {Scheduler,Speedrun,encode,decode,formatTime,duration,DEFAULTS}=SlateCore;
const {STARTERS,SOLVERS,CUSTOM_STARTER,startersForSolver,treePath,parseTree,buildDeck,coloring,referenceAnswers,equallyGoodGuess,nextOptimalGuess}=TrainerDeck;
let deck=null,cards={},entries={},STORAGE;
const $=id=>document.getElementById(id);
const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
const buttons=(element,items)=>{element.replaceChildren();for(const [label,action,cls] of items){let b=node('button',label,cls);b.type='button';b.addEventListener('click',action);element.append(b);}};
const BASE='slate-trainer:v2:'+location.pathname.replace(/index\.html$/,'').replace(/\/$/,'');
const normalizeSolver=solver=>solver==='speedydelete'?'gev':solver;
// GEV keeps its original namespace so saved reviews and practice stats remain available.
const solverStorage=solver=>solver==='olsen'?BASE:BASE+':'+(solver==='gev'?'speedydelete':solver);
let storageBlocked=false, scheduler;
let current=null,previous=null,feedback=null,view='train',customPoolExpanded=true;
let trainMode='second',lineFirst='*****',lineRun=null;
const lineSecond=Array(5).fill('*'),lineThird=Array(5).fill('*'),includedStarters=new Map(),lineInclusionInputs=new Map();
const expandedLineRows=new Set();
let filter=['*','*','*','*','*'],selectedBrowser=null,selectedBrowserSecond=null,swapTarget=null;
let run=null,runKeys=[],runTimer=null;
const PRACTICE_GUESSES=6, excludedPracticeSets=new Set(), excludedPracticeCards=new Set();
const PRACTICE_BONUSES=[-15,-15,-15,-5,5,15];
let practiceRound=null, practiceTimer=null, practiceStats;
let knownWords=new Set(),allowedWords=new Set(),dictionaryWords=null;
let referenceRequest,dictionaryRequest;
let customTree=null,customWorker=null;
const CUSTOM_TREE_STORAGE=BASE+':custom-tree:v1';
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
function progressPrefix(solver,starter,custom=false){
  return solverStorage(solver)+(custom?':custom':'')+':progress:'+starter+':';
}
function progressKey(next,custom=false){
  return progressPrefix(next.solver,next.starter,custom)+(next.previousSignature??next.signature);
}
function migrateCustomProgress(next){
  const previous=progressKey(next),target=progressKey(next,true);
  for(const suffix of ['',':practice']){
    const value=getLocal(previous+suffix);
    if(value!==null&&getLocal(target+suffix)===null&&!putLocal(target+suffix,value))return false;
  }
  return true;
}
function clearCustomProgress(word){
  const prefixes=[progressPrefix('wordybot',word,true)];
  // Before custom progress had its own namespace, these words only existed as custom decks.
  if(!STARTERS.includes(word))prefixes.push(progressPrefix('wordybot',word));
  try{
    for(let index=localStorage.length-1;index>=0;index--){
      const key=localStorage.key(index);
      if(prefixes.some(prefix=>key?.startsWith(prefix)))localStorage.removeItem(key);
    }
    return true;
  }catch{return false;}
}
function loadProgress(){
  storageBlocked=false;$('save-error').hidden=true;
  const storageSignature=deck.previousSignature??deck.signature;
  STORAGE=progressKey(deck,deck.starterChoice===CUSTOM_STARTER);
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
function activateDeck(next,starterChoice){
  deck={...next,starterChoice};cards=deck.cards;entries={...cards};
  if(deck.solvedAnswer)entries['22222']={pattern:'22222',guess:'Solved',count:1,answers:[deck.solvedAnswer]};
  knownWords=new Set(Object.values(deck.lines).flatMap(line=>line.map(step=>step.guess)));
  applyDictionary();loadProgress();
  resetPractice();
  loadPracticeStats();
  trainMode='second';lineFirst='*****';lineRun=null;clearLineSelection();expandedLineRows.clear();setTrainModes(false);
  current=null;previous=null;feedback=null;filter=Array(5).fill('*');selectedBrowser=null;swapTarget=null;run=null;runKeys=[];view='train';customPoolExpanded=true;
  for(const id of ['search','transfer','transfer-feedback','weights-feedback','set-size-feedback'])$(id)[id==='search'||id==='transfer'?'value':'textContent']='';
  $('set-filter').value='all';$('status-filter').value='all';$('sort').value='freq';
  $('starter').value=starterChoice;
  if(starterChoice===CUSTOM_STARTER)$('starter').selectedOptions[0].textContent=deck.starter;
  $('settings-heading').hidden=false;
  $('deck-settings').hidden=false;
  $('solver').value=deck.solver;
  document.title=deck.starter+' · '+SOLVERS[deck.solver]+' — Wordle recall trainer';
  $('deck-missing').hidden=true;$('main-nav').hidden=false;
  for(const section of document.querySelectorAll('.view'))section.hidden=section.id!==view;
  renderTrainMode();
  for(const b of document.querySelectorAll('nav button[data-view]'))b.disabled=false;
  updateNavigation();
  putLocal(BASE+':starter',starterChoice);
  putLocal(BASE+':solver',deck.solver);
  updateStats();if(!scheduler.seen.length&&scheduler.canIntroduce)readyToStart();else nextCard();
}
function customStarterDraft(){
  return $('custom-starter-word').value.trim().toUpperCase();
}
function updateCustomBuildButton(){
  const word=customStarterDraft();
  const unchanged=deck?.starterChoice===CUSTOM_STARTER&&word===deck.starter;
  $('custom-starter-build').disabled=$('custom-starter-word').disabled||!/^[A-Z]{5}$/.test(word)||unchanged;
}
function updateCustomBuildProgress(value){
  $('custom-starter-progress').value=value;
  $('custom-starter-percent').textContent=value+'%';
}
function cancelCustomBuild(keepProgress=false){
  customWorker?.terminate();customWorker=null;
  if(keepProgress)return;
  $('custom-starter-word').disabled=false;updateCustomBuildButton();
  $('custom-starter-building').hidden=true;$('custom-starter-error').textContent='';
}
function readCustomTree(){
  if(customTree)return customTree;
  try{return JSON.parse(getLocal(CUSTOM_TREE_STORAGE));}catch{return null;}
}
function showCustomSetup(){
  view='settings';
  $('settings-heading').hidden=true;
  $('deck-missing').hidden=true;
  $('settings').hidden=false;
  updateNavigation();
}
async function selectDeck(starter,solver,generated=null){
  if((!STARTERS.includes(starter)&&starter!==CUSTOM_STARTER)||!Object.hasOwn(SOLVERS,solver))return;
  const available=startersForSolver(solver);
  if(!available.includes(starter))starter=available[0];
  if(run&&!run.failed&&!run.completed&&!confirm('Abandon this speedrun?')){
    $('starter').value=deck.starterChoice;$('solver').value=deck.solver;return;
  }
  if(scheduler&&current&&feedback?.hit&&!feedback.committed)commitRating('good');
  if(scheduler)commitLineRating('good');
  if(scheduler)save();
  cancelCustomBuild(Boolean(generated));
  hideHoverPreview();stopTimer();stopPracticeTimer();run=null;current=null;feedback=null;scheduler=null;deck=null;
  const token=++loadToken,isCustom=starter===CUSTOM_STARTER,previousCustom=readCustomTree();
  for(const option of $('starter').options){
    option.disabled=!available.includes(option.value);
    if(option.value===CUSTOM_STARTER){
      option.hidden=solver!=='wordybot';
      option.textContent=previousCustom?.word??'Custom';
    }
  }
  $('starter').value=starter;$('solver').value=solver;
  $('custom-starter-setup').hidden=!isCustom;$('deck-settings').hidden=true;
  $('save-error').hidden=true;$('deck-missing').hidden=false;
  $('train-controls').hidden=true;$('main-nav').hidden=true;
  for(const section of document.querySelectorAll('.view'))section.hidden=true;
  for(const button of document.querySelectorAll('nav button[data-view]'))button.disabled=true;

  if(isCustom){
    putLocal(BASE+':starter',starter);putLocal(BASE+':solver',solver);
    const saved=generated??previousCustom;
    $('custom-starter-word').value=saved?.word??'';
    showCustomSetup();
    if(!saved){updateCustomBuildButton();return;}
    $('custom-starter-build').disabled=true;$('custom-starter-word').disabled=true;
    try{
      const [answers,allowed]=await Promise.all([loadReference(),loadDictionary()]);
      if(!allowed.has(saved.word))throw Error('Invalid word');
      const next={...await buildDeck(saved.tree,saved.word,answers,{customStarter:true}),solver};
      if(token!==loadToken)return;
      const replacing=generated&&previousCustom&&previousCustom.word!==saved.word;
      let warning='';
      if(!generated&&!saved.separateProgress){
        if(migrateCustomProgress(next)){
          customTree={...saved,separateProgress:true};
          putLocal(CUSTOM_TREE_STORAGE,JSON.stringify(customTree));
        }
      }else if(generated){
        customTree={...generated,separateProgress:true};
        const stored=putLocal(CUSTOM_TREE_STORAGE,JSON.stringify(customTree));
        const cleared=!stored||!replacing||clearCustomProgress(previousCustom.word);
        if(!stored)warning='The custom tree is available for this session. Browser storage is unavailable.';
        else if(!cleared)warning='The previous word’s progress could not be erased from browser storage.';
      }
      activateDeck(next,starter);
      if(warning)showError(warning);
    }catch(error){
      if(token!==loadToken)return;
      $('custom-starter-error').textContent='Could not load the custom tree. '+error.message;
    }finally{
      if(token===loadToken){
        $('custom-starter-word').disabled=false;updateCustomBuildButton();
        $('custom-starter-building').hidden=true;
      }
    }
    return;
  }

  $('deck-message').textContent='Loading '+SOLVERS[solver]+' '+starter+'…';
  try{
    const answers=await loadReference(),path=treePath(starter,solver);
    const res=await fetch(path,{cache:'no-cache'});
    if(!res.ok)throw Error('Tree file unavailable at '+path+'.');
    const next=await buildDeck(parseTree(await res.text()),starter,answers);
    if(token!==loadToken)return;
    activateDeck({...next,solver},starter);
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
function loadDictionary(){
  dictionaryRequest ||= (async()=>{
    const res=await fetch('wordle_allowed.txt',{cache:'no-cache'});
    if(!res.ok)throw Error('Could not load wordle_allowed.txt.');
    const words=new Set((await res.text()).toUpperCase().trim().split(/\s+/));
    const answers=await loadReference();
    if([...words].some(w=>!/^[A-Z]{5}$/.test(w))||[...answers].some(w=>!words.has(w)))throw Error('Invalid Wordle guess list.');
    dictionaryWords=words;
    applyDictionary();
    return words;
  })().catch(error=>{dictionaryRequest=null;throw error;});
  return dictionaryRequest;
}
$('custom-starter-word').addEventListener('input',updateCustomBuildButton);
$('custom-starter-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const button=$('custom-starter-build'),input=$('custom-starter-word');
  updateCustomBuildButton();
  if(button.disabled||$('starter').value!==CUSTOM_STARTER)return;
  const word=customStarterDraft(),token=loadToken;
  const errorMessage=$('custom-starter-error');
  button.disabled=true;input.disabled=true;
  errorMessage.textContent='';
  function fail(message){
    if(token!==loadToken)return;
    cancelCustomBuild();
    errorMessage.textContent=message;
  }
  try{
    const [answers,allowed]=await Promise.all([loadReference(),loadDictionary()]);
    if(token!==loadToken)return;
    if(!allowed.has(word)){fail('Invalid word');input.focus();return;}
    const previous=readCustomTree()?.word;
    if(previous&&previous!==word&&!confirm('Replace '+previous+' with '+word+'? All saved progress and practice statistics for the previous custom word will be erased.')){
      input.value=previous;cancelCustomBuild();input.focus();return;
    }
    updateCustomBuildProgress(0);$('custom-starter-building').hidden=false;
    customWorker=new Worker('entropy-worker.js?v=1');
    customWorker.onmessage=({data})=>{
      if(token!==loadToken)return;
      if(data.error){fail('Could not build the tree. '+data.error);return;}
      if(data.tree){
        updateCustomBuildProgress(100);
        selectDeck(CUSTOM_STARTER,'wordybot',{word,tree:data.tree});
      }else updateCustomBuildProgress(data.value);
    };
    customWorker.onerror=()=>fail('Could not run the entropy solver.');
    customWorker.postMessage({starter:word,answers:[...answers],allowed:[...allowed]});
  }catch(error){fail('Could not build the tree. '+error.message);}
});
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
function renderProgressMeter(id,seen,learned,total){
  const meter=$(id),seenPercent=total?100*seen/total:0,learnedPercent=total?100*learned/total:0;
  meter.children[0].style.width=learnedPercent+'%';
  meter.children[1].style.width=(seenPercent-learnedPercent)+'%';
  meter.setAttribute('aria-valuenow',String(Math.round(learnedPercent)));
  meter.setAttribute('aria-valuetext',Math.round(learnedPercent)+'% learned, '+Math.round(seenPercent)+'% seen');
}
function updateStats(){
  const count=scheduler.currentKeys.length,limit=scheduler.currentLimit,learned=scheduler.seen.filter(k=>scheduler.state(k).phase==='review');
  const due=scheduler.queues().due.length;
  const currentLearned=scheduler.currentKeys.filter(k=>scheduler.state(k).phase==='review').length;
  const weight=keys=>keys.reduce((sum,k)=>sum+cards[k].count,0);
  const learnedWeight=weight(learned),totalWeight=weight(Object.keys(cards));
  const coverage=100*learnedWeight/totalWeight;
  $('set-count').textContent='Set '+scheduler.currentNumber+': '+count+'/'+limit+' introduced · '+currentLearned+'/'+limit+' learned   •   '+due+' due';
  $('seen-count').textContent=scheduler.seen.length+'/'+Object.keys(cards).length+' introduced';
  $('learned-count').textContent=learned.length+' learned';
  $('coverage').textContent=coverage.toFixed(1)+'% weighted coverage';
  renderProgressMeter('train-meter',weight(scheduler.seen),learnedWeight,totalWeight);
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
function matchesRecommendation(word,expected,answers,previousGuesses){
  if(word===expected)return true;
  const upperBound=answers.reduce((sum,answer)=>sum+deck.lines[answer].length-previousGuesses,0);
  return equallyGoodGuess(word,expected,answers,deck.solver,allowedWords,upperBound);
}
function answer(word,reveal=false){
  if(!current||feedback)return;
  word=normalize(word);
  if(!reveal&&!isValidWord(word)){
    $('answer-status').textContent=dictionaryWords?'Invalid word':'Word not recognized. Only tree words are available right now.';
    $('answer-status').className='hint';
    $('guess').focus();$('guess').setSelectionRange(word.length,word.length);return;
  }
  const c=cards[current.key], hit=!reveal&&matchesRecommendation(word,c.guess,c.answers,1);feedback={hit,committed:false};
  $('guess').disabled=true;$('guess-form').hidden=reveal;
  $('train-guess-actions').hidden=true;
  $('answer-status').textContent=(hit?(word===c.guess?'Correct! ':'Just as good as optimal: '):reveal?'Revealed: ':'Incorrect. ') + c.guess;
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
  $('train-practice-line').hidden=!canPracticeLine(current.key);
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
  if(view!=='train'||trainMode!=='second'||e.key!=='Enter'||!feedback||['TEXTAREA','INPUT','BUTTON','SELECT'].includes(document.activeElement?.tagName)||
     document.activeElement?.classList.contains('answer-word'))return;
  e.preventDefault();if(!feedback.committed)commitRating('good');nextCard();
});
window.addEventListener('pagehide',()=>{
  if(current&&feedback?.hit&&!feedback.committed)commitRating('good');
  if(scheduler)commitLineRating('good');
});

function playableLineBranches(pattern){
  return Object.values(deck.thirdGuessBranches[pattern]??{}).filter(branch=>branch.guess);
}
function canPracticeLine(pattern){
  return playableLineBranches(pattern).length>0;
}
function lineProgress(pattern){
  const {learned,total}=scheduler.lineProgress(pattern);
  return learned+'/'+total;
}
function showLineProgress(first,stats,meter){
  renderLineProgress(stats,meter,scheduler.lineProgress(first));
}
function renderLineProgress(stats,meter,{learned,seen,due,total}){
  const percent=total?Math.round(100*learned/total):0;
  $(stats).textContent=learned+'/'+total+' lines learned ('+percent+'%) · '+seen+' seen · '+due+' due';
  renderProgressMeter(meter,seen,learned,total);
}
function lineReviewProgress(reviews,keys){
  const now=Date.now()/1000;
  let learned=0,seen=0,due=0;
  for(const key of keys){
    const state=reviews.state(key);
    if(!state.first_seen)continue;
    seen++;
    if(state.phase==='review')learned++;
    if(state.due<=now)due++;
  }
  return {learned,seen,due,total:keys.length};
}
function showLinePoolProgress(groups,stats='line-active-stats',meter='line-active-meter'){
  const reviews=scheduler.lineReviews,keys=groups?.flat()??reviews.seen;
  renderLineProgress(stats,meter,lineReviewProgress(reviews,keys));
}
function showGlobalLineProgress(){
  const {learned,seen,due,total}=scheduler.lineProgress(null);
  $('line-picker-stats').textContent='All seen lines ('+seen+'/'+total+') · '+due+' due';
  renderProgressMeter('line-picker-meter',seen,learned,total);
}
function matchesColorFilter(pattern,colors){
  return colors.every((color,index)=>color==='*'||pattern[index]===color);
}
function renderColorFilter(element,word,colors,refresh,cycle=['*','0','1','2']){
  renderTiles(element,word,colors.join(''),null,index=>{
    const focused=document.activeElement===element.children[index];
    colors[index]=cycle[(cycle.indexOf(colors[index])+1)%cycle.length];
    refresh();
    if(focused)element.children[index]?.focus();
  });
}
function clearLineSelection(){
  lineSecond.fill('*');lineThird.fill('*');includedStarters.clear();
}
function lineReviewKeys(first,second=null,third=null){
  return playableLineBranches(first).filter(branch=>second===null||branch.pattern===second)
    .flatMap(branch=>branch.answers.filter(answer=>third===null||deck.lines[answer][2].pattern===third)
      .map(answer=>first+'/'+branch.pattern+'/'+answer));
}
function includedLineGroups(){
  return [...includedStarters.values()].map(keys=>[...keys]);
}
function selectedLineGroups(){
  if(includedStarters.size)return includedLineGroups();
  if(lineFirst==='*****')return null;
  return [lineReviewKeys(lineFirst,selectedLineColoring(lineSecond),selectedLineColoring(lineThird))];
}
function selectedLineColoring(colors){
  return colors.every(color=>color==='*')?null:colors.join('');
}
function reflectLineInclusions(){
  lineSecond.fill('*');lineThird.fill('*');
  lineFirst=includedStarters.size===1?includedStarters.keys().next().value:'*****';
  const keys=includedLineGroups().flat();
  const seconds=new Set(keys.map(key=>key.split('/')[1]));
  if(seconds.size===1&&includedStarters.size===1){
    lineSecond.splice(0,5,...seconds.values().next().value);
    const thirds=new Set(keys.map(key=>deck.lines[key.split('/')[2]][2].pattern));
    if(thirds.size===1)lineThird.splice(0,5,...thirds.values().next().value);
  }
  renderLineSetup();
}
function syncLineInclusions(){
  for(const {first,keys,input} of lineInclusionInputs.values()){
    const chosen=includedStarters.get(first);
    const count=keys.filter(key=>chosen?.has(key)).length;
    input.checked=keys.length>0&&count===keys.length;
    input.indeterminate=count>0&&count<keys.length;
  }
  const groups=selectedLineGroups();
  const count=groups?.reduce((total,keys)=>total+keys.length,0)??scheduler.lineReviews?.seen.length??0;
  $('line-selected-count').textContent=' · '+count+' selected';
}
function renderLineSetup(){
  $('line-setup').hidden=false;$('line-session').hidden=true;
  const card=cards[lineFirst],allSeen=lineFirst==='*****';
  const playable=playableLineBranches(lineFirst),second=selectedLineColoring(lineSecond),third=selectedLineColoring(lineThird);
  const branch=playable.find(item=>item.pattern===second);
  const secondComplete=second!==null&&!second.includes('*');
  const thirdComplete=third!==null&&!third.includes('*');
  const invalidSecond=second!==null&&!branch;
  const invalidThird=third!==null&&(!branch||!lineReviewKeys(lineFirst,second,third).length);
  const colors=[...lineFirst];
  renderColorFilter($('line-first-tiles'),deck.starter,colors,()=>{
    lineFirst=colors.join('');clearLineSelection();renderLineSetup();
  });
  if(playable.length){
    renderColorFilter($('line-second-tiles'),card.guess,lineSecond,()=>{
      includedStarters.clear();lineThird.fill('*');renderLineSetup();
    });
  }else renderTiles($('line-second-tiles'),'•••••','*****');
  if(branch){
    renderColorFilter($('line-third-tiles'),branch.guess,lineThird,()=>{
      includedStarters.clear();renderLineSetup();
    });
  }else renderTiles($('line-third-tiles'),'•••••','*****');
  $('line-second-gray').disabled=!playable.length;
  $('line-second-clear').disabled=second===null&&!includedStarters.size;
  $('line-third-gray').disabled=!branch;
  $('line-third-clear').disabled=!branch||(third===null&&!includedStarters.size);
  $('line-selection-status').textContent=includedStarters.size||allSeen?'':lineFirst.includes('*')?'Set all five starter colors or clear this row.':!playable.length
    ?(card||lineFirst==='22222'&&deck.solvedAnswer?'This coloring already solves in two guesses or fewer.':'No answers match this starter coloring.')
    :invalidSecond?(secondComplete?'No line matches this second coloring.':'Set all five colors or clear this row.')
    :invalidThird?(thirdComplete?'No line matches this third coloring.':'Set all five colors or clear this row.'):'';
  syncLineInclusions();
  const groups=selectedLineGroups();
  $('line-start').disabled=!(groups?.some(keys=>keys.length>0)??scheduler.lineReviews?.seen.length);
  $('line-picker-meter').setAttribute('aria-label',groups?'Selected practice pool progress':'Global line progress');
  if(groups)showLinePoolProgress(groups,'line-picker-stats','line-picker-meter');
  else showGlobalLineProgress();
}
function renderLineRecommendations(){
  const showUnseen=$('line-include-unseen').checked,order=$('line-recommendation-sort').value==='common'?-1:1;
  const list=$('line-recommendation-rows'),reviews=scheduler.lineReviews;
  const query=$('line-recommendation-search').value.trim().toUpperCase(),now=Date.now()/1000;
  const scrollTop=list.scrollTop;
  list.replaceChildren();lineInclusionInputs.clear();
  const compare=(a,b)=>order*(a.answers.length-b.answers.length);
  const matches=(answer,from)=>deck.lines[answer].slice(from).some(step=>step.guess.includes(query)||step.pattern.includes(query));

  function renderRow(container,{id,first,step,next,keys,label,renderChildren,onOpen}){
    const item=node('div'),entry=node('div',undefined,'line-recommendation-parent');
    const input=node('input');input.type='checkbox';input.disabled=!keys.length;
    const row=node(renderChildren||onOpen?'button':'label',undefined,'line-recommendation-row');
    const tiles=step?node('span',undefined,'board small'):null;
    if(tiles){renderTiles(tiles,step.guess,step.pattern);row.append(tiles);}
    if(next)row.append(node('strong',next,'line-recommendation-guess'));
    row.append(node('span',label,'muted'));
    const description=[tiles?.getAttribute('aria-label'),next,label].filter(Boolean).join(' · ');
    input.setAttribute('aria-label','Include '+description);
    if(row.tagName==='BUTTON'){row.type='button';row.setAttribute('aria-label',description);}
    else{input.id='line-choice-'+id;row.htmlFor=input.id;}
    entry.append(input,row);item.append(entry);container.append(item);
    lineInclusionInputs.set(id,{first,keys,input});
    input.addEventListener('change',()=>{
      const chosen=includedStarters.get(first)??new Set();
      for(const key of keys){if(input.checked)chosen.add(key);else chosen.delete(key);}
      if(chosen.size)includedStarters.set(first,chosen);else includedStarters.delete(first);
      reflectLineInclusions();
    });
    if(!renderChildren){if(onOpen)row.addEventListener('click',onOpen);return;}
    const panel=node('div',undefined,'line-recommendation-children'),children=node('div'),arrow=node('span',undefined,'muted');
    panel.id='recommended-lines-'+id;
    row.setAttribute('aria-controls',panel.id);arrow.setAttribute('aria-hidden','true');
    row.append(arrow);panel.append(children);item.append(panel);
    function update(){
      const expanded=expandedLineRows.has(id);
      if(expanded&&!children.children.length)renderChildren(children);
      row.setAttribute('aria-expanded',String(expanded));arrow.textContent=expanded?'▾':'▸';
      panel.classList.toggle('expanded',expanded);panel.inert=!expanded;
    }
    row.addEventListener('click',()=>{
      if(expandedLineRows.has(id))expandedLineRows.delete(id);else expandedLineRows.add(id);
      update();if(onOpen)onOpen();else syncLineInclusions();
    });
    update();
  }
  function renderAnswersUnder(container,first,prefix,answers,visible,index){
    const split=new Map();
    for(const answer of answers){
      const step=deck.lines[answer][index];
      const group=split.get(step.pattern)??[];
      group.push(answer);split.set(step.pattern,group);
    }
    const groups=[...split.values()].sort((a,b)=>order*(a.length-b.length));
    for(const group of groups){
      const shown=group.filter(answer=>visible.includes(answer));
      if(!shown.length)continue;
      const [answer]=group,line=deck.lines[answer],keys=group.map(word=>prefix+'/'+word);
      const step=line[index],next=line[index+1]?.guess;
      const path=prefix+'/'+line.slice(2,index+1).map(move=>move.pattern).join('/');
      const status=group.length===1?reviewStatus(keys[0]):group.length+' answers';
      renderRow(container,{id:next?path:keys[0],first,step,next,keys,label:status,
        renderChildren:next?children=>renderAnswersUnder(children,first,prefix,group,shown,index+1):null});
    }
  }

  function reviewStatus(key){
    const state=reviews.state(key);
    return !state.first_seen?'New':state.due<=now?'Due':state.phase==='review'?'Learned':'Learning';
  }
  for(const card of Object.values(cards).sort(compare)){
    const first=card.pattern;
    if(!showUnseen&&!scheduler.state(first).first_seen)continue;
    const branches=playableLineBranches(first).sort(compare);
    const matchesStarter=!query||first.includes(query)||card.guess.includes(query);
    const visible=matchesStarter?card.answers:card.answers.filter(answer=>matches(answer,1));
    const visibleBranches=branches.filter(branch=>branch.answers.some(answer=>visible.includes(answer)));
    if(!visibleBranches.length&&!(query&&visible.length&&!branches.length))continue;
    const {learned,total}=scheduler.lineProgress(first,now);
    renderRow(list,{id:first,first,step:{guess:deck.starter,pattern:first},next:card.guess,keys:lineReviewKeys(first),
      label:card.count+' answers · '+learned+'/'+total+' lines learned',
      onOpen:()=>{
        if(!includedStarters.size&&lineFirst!==first){lineFirst=first;clearLineSelection();}
        renderLineSetup();
      },
      renderChildren:visibleBranches.length?container=>{
        for(const branch of visibleBranches){
          const prefix=first+'/'+branch.pattern;
          const keys=branch.answers.map(answer=>prefix+'/'+answer);
          const shown=branch.answers.filter(answer=>visible.includes(answer));
          const continues=shown.some(answer=>deck.lines[answer].length>3);
          renderRow(container,{id:prefix,first,step:{guess:card.guess,pattern:branch.pattern},next:branch.guess,
            keys,label:keys.length===1?reviewStatus(keys[0]):keys.length+' answers',
            onOpen:()=>{
              if(!includedStarters.size){
                lineFirst=first;lineSecond.splice(0,5,...branch.pattern);lineThird.fill('*');
              }
              renderLineSetup();
            },
            renderChildren:continues?children=>renderAnswersUnder(children,first,prefix,branch.answers,shown,2):null});
        }
      }:null});
  }
  if(!list.children.length)list.append(node('p',query?'No matching lines.':'No lines from seen starter colorings.','sub'));
  list.scrollTop=scrollTop;syncLineInclusions();
}
$('line-recommendation-search').addEventListener('input',renderLineRecommendations);
$('line-include-unseen').addEventListener('change',renderLineRecommendations);
$('line-recommendation-sort').addEventListener('change',renderLineRecommendations);
function renderTrainMode(){
  const full=trainMode==='line';
  $('train-controls').hidden=full;$('train-second').hidden=full;$('train-lines').hidden=!full;
  for(const mode of ['second','line']){
    const button=$('train-mode-'+mode),active=trainMode===mode;
    button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
  }
  if(full){
    if(!lineRun){renderLineSetup();renderLineRecommendations();}
    else{
      if(!lineRun.testMode&&!lineRun.seenOnly)showLinePoolProgress(lineRun.groups);
      if(lineRun.stage<4)$('line-guess').focus();
    }
  }
}
function openFullLine(pattern,second=null){
  if(second===null?!canPracticeLine(pattern):!deck.thirdGuessBranches[pattern]?.[second]?.guess)return;
  commitLineRating('good');lineFirst=pattern;lineRun=null;trainMode='line';
  clearLineSelection();
  if(second!==null)lineSecond.splice(0,5,...second);
  if(view==='train'){hideHoverPreview();renderTrainMode();}else switchView('train');
  $('line-start').focus();
}
for(const mode of ['second','line'])$('train-mode-'+mode).addEventListener('click',()=>{
  setTrainModes(false);
  if(view!=='train'){
    const previousMode=trainMode;trainMode=mode;switchView('train');
    if(view!=='train')trainMode=previousMode;
    return;
  }
  if(trainMode===mode){$('train-tab').focus();return;}
  trainMode=mode;hideHoverPreview();renderTrainMode();
  if(mode==='second')resumeSecondGuess();
  else if(!lineRun)$('line-first-tiles').firstElementChild?.focus();
});
$('train-practice-line').addEventListener('click',()=>{if(current)openFullLine(current.key);});
$('browser-practice-line').addEventListener('click',()=>{if(selectedBrowser)openFullLine(selectedBrowser,selectedBrowserSecond);});
for(const [action,color] of [['gray','0'],['clear','*']]){
  $('line-first-'+action).addEventListener('click',()=>{
    lineFirst=color.repeat(5);clearLineSelection();renderLineSetup();
  });
  $('line-second-'+action).addEventListener('click',()=>{clearLineSelection();lineSecond.fill(color);renderLineSetup();});
  $('line-third-'+action).addEventListener('click',()=>{
    includedStarters.clear();lineThird.fill(color);renderLineSetup();
  });
}
function markLineGuess(row,correct,automatic,hinted){
  const assisted=automatic||hinted;
  const label=automatic?'Second guess played automatically':hinted?'Hint used':correct?'Accepted guess':'Missed the optimal guess';
  const mark=node('span',assisted?'':correct?'✓':'✕','practice-guess-mark '+(assisted?'hint-used':correct?'correct':'wrong'));
  mark.setAttribute('role','img');mark.setAttribute('aria-label',label);mark.title=label;row.append(mark);
}
function addKeyboardColors(colors,word,pattern){
  [...word].forEach((letter,index)=>{
    if(pattern[index]>(colors.get(letter)??''))colors.set(letter,pattern[index]);
  });
}
function paintGuessKeyboard(keys,colors,disabled){
  for(const [letter,key] of keys){
    if(letter.length===1)key.dataset.color=colors.get(letter)??'';
    key.disabled=disabled;
  }
}
function nextLineGuess(){
  if(!lineRun||lineRun.stage===4)return null;
  return lineRun.stage===2?cards[lineRun.first].guess:lineRun.expected;
}
function renderLineGuess(){
  const {first,moves,stage,hint}=lineRun;
  const colors=new Map(),history=$('line-history');
  const opener={guess:deck.starter,pattern:first};
  const remaining=stage===4?remainingWordsByGuess(moves,[...cards[first].answers]):null;
  const openerRow=guessRow(opener.guess,opener.pattern);
  if(remaining)openerRow.append(remainingIndicator(cards[first].answers));
  history.replaceChildren(openerRow);
  addKeyboardColors(colors,opener.guess,opener.pattern);
  for(const [index,{guess,pattern,correct,automatic,hinted}] of moves.entries()){
    const row=guessRow(guess,pattern);
    if(pattern==='*****')for(const tile of row.firstElementChild.children)tile.dataset.filled='';
    markLineGuess(row,correct,automatic,hinted);
    if(remaining&&correct&&pattern!=='22222')row.append(remainingIndicator(remaining[index]));
    history.append(row);
    if(correct)addKeyboardColors(colors,guess,pattern);
  }
  const draft=$('line-guess').value;
  const draftWithHint=(draft+(hint??'').slice(draft.length)).padEnd(5,' ');
  const rows=Math.max(6,moves.length+1+(stage!==4?1:0));
  for(let index=moves.length+1;index<rows;index++){
    const active=stage!==4&&index===moves.length+1;
    const row=guessRow(active?draftWithHint:'     ','*****');
    row.setAttribute('aria-hidden','true');
    if(active)[...row.firstElementChild.children].forEach((tile,i)=>{
      if(i<draft.length)tile.dataset.filled='';
      else if(hint)tile.dataset.hint='';
    });
    history.append(row);
  }
  $('line-keyboard').hidden=stage===4;
  $('line-guess-actions').hidden=stage===4;
  $('line-reveal-next').disabled=!nextLineGuess();
  paintGuessKeyboard(lineKeys,colors,stage===4);
}
function prepareLineGuess(label){
  lineRun.hint=null;$('line-hint-status').textContent='';
  $('line-guess-label').textContent=label;$('line-guess').value='';$('line-form').hidden=false;
  $('line-result').textContent='';$('line-answer-area').hidden=true;
  $('line-show-words').setAttribute('aria-expanded','false');
  $('line-next').hidden=true;$('line-grade-buttons').hidden=true;
  renderLineGuess();$('line-guess').focus();
}
function startLine(groups,previousKey=null,testMode=$('line-test-mode').checked){
  const reviews=scheduler.lineReviews;
  if(!reviews)return;
  const keys=groups?.[0]??null;
  let selected;
  if(testMode){
    const candidates=keys??reviews.seen;
    const pool=candidates.length>1?candidates.filter(key=>key!==previousKey):candidates;
    if(pool.length)selected={key:pool[Math.floor(Math.random()*pool.length)],kind:'test'};
  }else selected=reviews.choose(previousKey,undefined,{keys,allowNew:keys!==null});
  if(!selected)return;
  const {key,kind}=selected,[first,,answer]=key.split('/');
  if(kind==='new'){reviews.introduce(key);save();}
  hideHoverPreview();
  const pool=groups?.flat()??reviews.seen;
  const seenOnly=pool.length===1;
  lineRun={groups,key,kind,first,answer,seenOnly,testMode,stage:2,
    moves:[],candidates:cards[first].answers,answerListGuess:deck.starter,canonical:true};
  $('line-setup').hidden=true;$('line-session').hidden=false;
  const phase=reviews.state(key).phase;
  $('line-progress').textContent=testMode?'Test mode':seenOnly?'Single-line practice':kind==='new'?'New line':
    kind==='due'?(phase==='review'?'Scheduled line review':'Learning line review'):
    phase==='review'?'Learned line practice':'Learning line practice';
  $('line-progress').hidden=false;$('line-second-result').textContent='';
  $('line-active-progress').hidden=testMode||seenOnly;
  if(!testMode&&!seenOnly)showLinePoolProgress(groups);
  if($('line-auto-second').checked)submitLineGuess(cards[first].guess,true);
  else prepareLineGuess('Second guess');
}
function commitLineRating(rating){
  if(!lineRun?.pendingRating)return;
  scheduler.lineReviews.grade(lineRun.key,rating,{ahead:lineRun.kind==='ahead'});
  lineRun.pendingRating=false;save();
  showLinePoolProgress(lineRun.groups);
}
function nextLine(){
  if(!lineRun)return;
  commitLineRating('good');
  const {groups,key,testMode}=lineRun;
  // Each selected starter coloring gets a turn, regardless of its number of lines.
  startLine(groups?.length>1?[...groups.slice(1),groups[0]]:groups,key,testMode);
}
function finishLine(correct,answers){
  const reviews=scheduler.lineReviews,{key,kind,seenOnly,testMode}=lineRun;
  const ahead=kind==='ahead';
  lineRun.stage=4;lineRun.pendingRating=!testMode&&!seenOnly;
  $('line-form').hidden=true;$('line-answer-area').hidden=!answers;
  if(answers)showLineAnswers(answers);
  renderLineGuess();
  if(lineRun.pendingRating&&correct&&!reviews.practiceOnly(key,ahead)){
    const grades=$('line-grade-buttons');grades.hidden=false;
    buttons(grades,['hard','good','easy'].map(rating=>[
      rating[0].toUpperCase()+rating.slice(1)+' · '+duration(reviews.grade(key,rating,{ahead,commit:false}).delay),
      ()=>{commitLineRating(rating);nextLine();},rating==='good'?'primary':''
    ]));
    grades.querySelector('button.primary')?.focus({preventScroll:true});
  }else{
    commitLineRating(correct?'good':'again');
    $('line-next').hidden=false;$('line-next').focus({preventScroll:true});
  }
}
function showLineAnswers(answers){
  $('line-answer-title').textContent='All possible answers after '+lineRun.answerListGuess;
  renderAnswers($('line-answers'),answers);
}
$('line-start').addEventListener('click',()=>startLine(selectedLineGroups()));
$('line-next').addEventListener('click',nextLine);
$('line-reveal-next').addEventListener('click',()=>{
  const hint=nextLineGuess();if(!hint)return;
  lineRun.hint=hint;
  $('line-hint-status').textContent='Next optimal guess '+hint;
  renderLineGuess();$('line-guess').focus();
});
$('line-show-words').addEventListener('click',()=>{
  if(!lineRun||lineRun.stage===4)return;
  const area=$('line-answer-area');
  const show=area.hidden;
  area.hidden=!show;
  $('line-show-words').setAttribute('aria-expanded',String(show));
  if(show)showLineAnswers(lineRun.candidates);
  else hideHoverPreview();
});
$('line-back').addEventListener('click',()=>{
  commitLineRating('good');hideHoverPreview();lineRun=null;renderLineSetup();renderLineRecommendations();$('line-start').focus();
});
$('line-history').addEventListener('click',()=>{if(lineRun?.stage<4)$('line-guess').focus();});
$('line-guess').addEventListener('input',e=>{e.target.value=normalize(e.target.value);renderLineGuess();});
$('line-form').addEventListener('submit',e=>{
  e.preventDefault();
  submitLineGuess($('line-guess').value);
});
function submitLineGuess(guess,automatic=false){
  if(!lineRun||lineRun.stage===4)return;
  const {answer,stage,moves,candidates,canonical,hint}=lineRun,result=$('line-result');
  if(!automatic&&!isValidWord(guess)){
    const input=$('line-guess');
    result.className='hint';result.textContent='Invalid word';
    input.focus();input.setSelectionRange(guess.length,guess.length);return;
  }
  const second=stage===2;
  const recommendation=nextLineGuess();
  const correct=canonical?matchesRecommendation(guess,recommendation,candidates,moves.length+1)
    :equallyGoodGuess(guess,recommendation,candidates,deck.solver,allowedWords);
  const solved=correct&&guess===answer;
  const pattern=correct?coloring(guess,answer):'*****';
  moves.push({guess,pattern,correct,automatic,hinted:Boolean(hint)});
  $('line-hint-status').textContent='';
  if(!correct||solved){
    result.className=correct?'correct':'wrong';
    result.textContent=solved?'Solved in '+(moves.length+1)+' guesses.':'Recommended guess: '+recommendation;
    if(correct&&guess!==recommendation)result.textContent+=' · Just as good as optimal: '+recommendation;
    finishLine(correct,candidates);
    return;
  }
  lineRun.stage=3;
  lineRun.answerListGuess=guess;
  lineRun.candidates=candidates.filter(word=>coloring(guess,word)===pattern);
  lineRun.canonical=canonical&&guess===recommendation;
  lineRun.expected=lineRun.canonical?deck.lines[answer][moves.length+1]?.guess:null;
  lineRun.expected??=nextOptimalGuess(lineRun.candidates,deck.solver,allowedWords);
  prepareLineGuess(second?'Third guess':'Next guess');
  result.className='correct';
  result.textContent=guess===recommendation?'':'Just as good as optimal: '+recommendation;
}

function status(k){if(k==='22222')return 'Solved';const s=scheduler.state(k);return !s.first_seen?'Unseen':s.phase==='review'?'Learned':'Seen';}

function option(el,val,label){const o=node('option',label);o.value=val;el.append(o);}
function renderBrowser(){
  const setPicker=$('set-filter'),old=setPicker.value, assignments=scheduler.assignments;
  setPicker.replaceChildren();option(setPicker,'all','All sets');
  for(let i=1;i<=scheduler.currentNumber;i++)option(setPicker,String(i),'Set '+i);
  option(setPicker,'unassigned','Unassigned');setPicker.value=[...setPicker.options].some(o=>o.value===old)?old:'all';
  renderColorFilter($('filter-tiles'),deck.starter,filter,renderBrowser);
  const q=$('search').value.trim().toUpperCase(), f=$('status-filter').value, group=setPicker.value, sort=$('sort').value;
  let rows=Object.values(entries).filter(c=>{
    const st=status(c.pattern), n=assignments[c.pattern];
    return (!q||c.pattern.includes(q)||c.guess.toUpperCase().includes(q)||
       c.answers.some(w=>w.includes(q))||scheduler.state(c.pattern).note.toUpperCase().includes(q))&&
       matchesColorFilter(c.pattern,filter)&&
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
    for(const t of [c.guess,c.count,formatFrequency(c.count),status(c.pattern),assignments[c.pattern]??'—',lineProgress(c.pattern)])tr.append(node('td',String(t)));
    const choose=()=>{selectedBrowser=c.pattern;for(const r of tbody.rows)r.classList.toggle('selected',r.dataset.pattern===selectedBrowser);renderBrowserDetail();};
    tr.addEventListener('click',choose);tr.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choose();}});tbody.append(tr);
  }
  renderBrowserDetail();
}
function renderBrowserDetail(){
  hideHoverPreview();
  selectedBrowserSecond=null;
  const el=$('browser-detail');el.hidden=!selectedBrowser;if(!selectedBrowser)return;
  const c=entries[selectedBrowser],set=scheduler.assignments[selectedBrowser];
  const colorings=$('browser-second-colorings');
  const branches=Object.values(deck.thirdGuessBranches[c.pattern]??{})
    .sort((a,b)=>b.answers.length-a.answers.length||a.pattern.localeCompare(b.pattern));
  colorings.replaceChildren();
  colorings.hidden=!branches.length;
  const choices=[],sections={Learned:[],Seen:[],Unseen:[]};
  for(const branch of branches){
    const states=branch.answers.map(answer=>scheduler.lineReviewState(c.pattern,branch,answer));
    const status=states.every(state=>state?.phase==='review')?'Learned':
      states.some(state=>state?.first_seen)?'Seen':'Unseen';
    sections[status].push(branch);
  }
  function selectAnswers(button,branch=null){
    selectedBrowserSecond=branch?.pattern??null;
    $('browser-practice-line').disabled=branch?!branch.guess:!canPracticeLine(c.pattern);
    const answers=branch?.answers??c.answers;
    for(const option of choices){
      option.classList.toggle('active',option===button);
      option.setAttribute('aria-pressed',String(option===button));
    }
    const count=answers.length;
    $('browser-detail-title').textContent=c.guess+' · '+count+' possible '+(count===1?'answer':'answers')+(set?' · Set '+set:'');
    renderAnswers($('browser-answers'),answers);
  }
  for(const [status,group] of Object.entries(sections)){
    if(!group.length)continue;
    const section=node('section'),heading=node('h3',status),row=node('div',undefined,'buttons center');
    section.append(heading,row);colorings.append(section);
    for(const branch of group){
      const button=node('button',undefined,'browser-second-coloring'),tiles=node('span',undefined,'board small');
      button.type='button';
      renderTiles(tiles,c.guess,branch.pattern);
      button.setAttribute('aria-label',tiles.getAttribute('aria-label')+' · '+branch.answers.length+
        (branch.answers.length===1?' possible answer':' possible answers'));
      button.append(tiles);
      button.addEventListener('click',event=>{
        if(button.getAttribute('aria-pressed')==='true'||event.detail>1)selectAnswers(null);
        else selectAnswers(button,branch);
      });
      row.append(button);choices.push(button);
    }
  }
  selectAnswers(null);
  $('browser-hint').textContent=scheduler.state(c.pattern).note||'';
  $('change-set').disabled=!set||scheduler.sets.length<2;
  showLineProgress(c.pattern,'browser-line-stats','browser-line-meter');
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
function remainingWordsByGuess(line,pool){
  let remaining=[...pool].sort();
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
  const remainingByGuess=finished===null?null:remainingWordsByGuess(line,practiceRound.pool);
  const draft=$('practice-guess').value;
  const draftWithHint=(draft+(hint??'').slice(draft.length)).padEnd(5,' ');
  history.replaceChildren();
  const colors=new Map();
  for(let index=0;index<PRACTICE_GUESSES;index++){
    const word=guesses[index],active=index===guesses.length&&finished===null;
    const pattern=line[index]?.pattern??'*****';
    const row=guessRow(word??(active?draftWithHint:'     '),pattern);
    if(word){
      addKeyboardColors(colors,word,pattern);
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
  paintGuessKeyboard(practiceKeys,colors,practiceRound.finished!==null);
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
    renderSolverLine($('practice-line-board'),answer,remainingWordsByGuess(deck.lines[answer],practiceRound.pool));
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
  if(view==='train'){
    if(trainMode==='line'&&lineRun&&lineRun.stage<4)return {inputId:'line-guess',formId:'line-form',render:renderLineGuess};
    if(trainMode==='second'&&current&&!feedback&&!$('guess-form').hidden)return {inputId:'guess',formId:'guess-form',render:renderTrainGuess};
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
const lineKeys=buildGuessKeyboard($('line-keyboard'),key=>{
  if(lineRun?.stage<4)editGuess('line-guess','line-form',key,renderLineGuess);
});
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
    if(normalizeSolver(backup?.solver??'olsen')!==deck.solver)throw Error('Select the solver used to create this backup.');
    const candidate=new Scheduler(deck,backup);if(!confirm('Replace current progress with this backup ('+candidate.seen.length+' introduced cards)? Export the current progress first if needed.'))return;
    scheduler=candidate;resetPractice();lineRun=null;save(true);current=null;previous=null;feedback=null;selectedBrowser=null;updateStats();renderSettings();$('transfer-feedback').textContent='Imported '+candidate.seen.length+' introduced cards successfully. Continue in Train.';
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
function resumeSecondGuess(){
  if(!current){if(!scheduler.seen.length&&scheduler.canIntroduce)readyToStart();else nextCard();}
  else if(!feedback&&scheduler.data.practice_scope==='custom'&&!scheduler.practiceKeys.includes(current.key))nextCard();
  updateStats();if(current&&!feedback)$('guess').focus();
}
function switchView(target){
  if(!scheduler||target===view)return;
  if(view==='speed'&&run&&!run.failed&&!run.completed){if(!confirm('Abandon this speedrun?'))return;stopTimer();run=null;}
  if(view==='practice')stopPracticeTimer();
  setTrainModes(false);hideHoverPreview();
  view=target;updateNavigation();
  for(const section of document.querySelectorAll('.view'))section.hidden=section.id!==target;
  if(target==='train'){
    renderTrainMode();if(trainMode==='second')resumeSecondGuess();
  }
  else if(target==='browse')renderBrowser();
  else if(target==='practice')renderPractice();
  else if(target==='speed')renderSpeed();
  else if(target==='settings')renderSettings();
}
function setTrainModes(open,focus=true){
  open=open&&Boolean(scheduler);
  $('train-mode-menu').hidden=!open;
  $('train-tab').setAttribute('aria-expanded',String(open));
  if(open&&focus)$('train-mode-'+trainMode).focus();
}
for(const button of document.querySelectorAll('nav button[data-view]'))button.addEventListener('click',event=>{
  const train=button.dataset.view==='train';
  const toggle=train&&event.target.closest?.('[data-train-arrow]');
  const open=toggle&&$('train-mode-menu').hidden;
  switchView(button.dataset.view);
  if(toggle&&view==='train')setTrainModes(open);
});
$('train-nav-item').addEventListener('pointerenter',event=>{
  if(event.pointerType!=='touch'&&scheduler)setTrainModes(true,false);
});
$('train-nav-item').addEventListener('pointerleave',()=>{
  if(!$('train-mode-menu').contains(document.activeElement))setTrainModes(false);
});
$('train-tab').addEventListener('keydown',event=>{
  if(event.key!=='ArrowDown')return;
  event.preventDefault();setTrainModes(true);
});
document.addEventListener('click',event=>{
  if(!$('train-mode-menu').hidden&&!$('train-nav-item').contains(event.target))setTrainModes(false);
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!$('train-mode-menu').hidden){setTrainModes(false);$('train-tab').focus();}
});
const savedStarter=getLocal(BASE+':starter'),savedSolver=normalizeSolver(getLocal(BASE+':solver'));
selectDeck(savedStarter===CUSTOM_STARTER||STARTERS.includes(savedStarter)?savedStarter:'SALET',Object.hasOwn(SOLVERS,savedSolver)?savedSolver:'wordybot');
loadDictionary().catch(()=>{});
