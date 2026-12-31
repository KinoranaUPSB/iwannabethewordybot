const assert=require('node:assert/strict');
const fs=require('node:fs');
const {Scheduler,encode,decode}=require('./core.js');
const {STARTERS,coloring,parseTree,buildDeck,referenceAnswers,treePath}=require('./loader.js');
const ref=new Set(fs.readFileSync('wordle_answers.txt','utf8').toUpperCase().trim().split(/\s+/));
const allowed=new Set(fs.readFileSync('wordle_allowed.txt','utf8').toUpperCase().trim().split(/\s+/));
const removed=['GIPSY','GYPSY'];
for(const word of removed){assert(!ref.has(word));assert(!allowed.has(word));}
function raw(n){
  if(n.terminal)return n.guess.toLowerCase();
  return {guess:n.guess.toLowerCase(),map:Object.fromEntries(Object.entries(n.branches).map(([k,b])=>[k,b.solved?b.answer.toLowerCase():raw(b.next)]))};
}
function fixture(guess,answers){
  const groups={};
  for(const answer of answers)(groups[coloring(guess,answer)]||=[]).push(answer);
  return {guess:guess.toLowerCase(),map:Object.fromEntries(Object.entries(groups).map(([p,a])=>[p,a.length===1?a[0].toLowerCase():fixture(a[0],a)]))};
}
function assertSolverLines(deck,tree){
  assert.deepEqual(new Set(Object.keys(deck.lines)),ref);
  for(const [answer,line] of Object.entries(deck.lines)){
    let branch=tree;
    assert.equal(line[0].guess,deck.starter);
    assert.deepEqual(line.at(-1),{guess:answer,pattern:'22222'});
    for(const {guess,pattern} of line){
      assert.equal(guess,(typeof branch==='string'?branch:branch.guess).toUpperCase());
      assert.equal(pattern,coloring(guess,answer));
      if(typeof branch!=='string')branch=branch.map[pattern];
    }
    assert.equal(branch.toUpperCase(),answer);
  }
}
(async()=>{
  assert.equal(parseTree("export default {guess:'slate',map:{'22222':'slate',},};").guess,'slate');
  assert.throws(()=>parseTree('export default (()=>{ return {}; })()'));
  assert.throws(()=>parseTree('export default {guess: window.location}'));
  assert.equal(coloring('SPEED','ABBEY'),'00020');
  const decks={};
  for(const starter of STARTERS){
    const readTree=solver=>{
      const source=fs.readFileSync(treePath(starter,solver),'utf8');
      for(const word of removed)assert(!source.toUpperCase().includes('"'+word+'"'));
      return parseTree(source);
    };
    const olsenTree=readTree('olsen');
    const d=await buildDeck(olsenTree,starter,ref);
    const wordyTree=readTree('wordybot');
    const wordy=await buildDeck(wordyTree,starter,ref);
    assertSolverLines(d,olsenTree);
    assertSolverLines(wordy,wordyTree);
    assert.equal(d.total,2313);
    assert.equal(d.solvedAnswer,ref.has(starter)?starter:null);
    assert.equal(Object.values(d.cards).reduce((n,c)=>n+c.count,0),2313-(d.solvedAnswer?1:0));
    assert.deepEqual(referenceAnswers(wordy),ref);
    assert.deepEqual(Object.keys(wordy.cards).sort(),Object.keys(d.cards).sort());
    for(const [k,card] of Object.entries(d.cards))assert.deepEqual(wordy.cards[k].answers,card.answers);
    assert.notEqual(wordy.signature,d.signature);
    assert.equal(wordyTree.ranking.counts.reduce((sum,count)=>sum+count,0),2313);
    assert.equal(wordyTree.ranking.counts.length,wordyTree.depth+1);
    const s=new Scheduler(d),key=Object.keys(d.cards)[0];s.introduce(key);s.note(key,'test '+starter);
    assert.equal(new Scheduler(d,decode(encode(s.export()))).state(key).note,'test '+starter);
    assert.throws(()=>new Scheduler(wordy,s.export()),/does not match/);
    assert.notEqual(d.previousSignature,d.signature);
    assert.deepEqual(new Scheduler(d,{...s.export(),deck:d.previousSignature}).export(),s.export());
    decks[starter]=s;
    if(starter!=='SALET')assert.throws(()=>new Scheduler(d,decks.SALET.export()),/selected starter/);
  }
  await assert.rejects(buildDeck(fixture('SALET',[...ref]),'REAST',ref),/not for/);
  await assert.rejects(buildDeck(fixture('SLATE',['SLATE','CRATE']),'SLATE',ref),/must contain the .* answers/);
  console.log('PASS loader: all 12 shipped decks and every solver line, identical answer groups per starter, distinct solver recommendations, and invalid tree rejection.');
  if(process.argv[2]){
    const source=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
    const original=await buildDeck(parseTree('export default '+JSON.stringify(raw(source.tree))+';'),'SLATE',ref);
    const scraped=await buildDeck(source,'SLATE',ref);
    assert.deepEqual(original,scraped);
    console.log('PASS real SLATE tree re-encoded in raw module format with the same guesses, answers and signature.');
  }
})().catch(err=>{console.error(err);process.exitCode=1});
