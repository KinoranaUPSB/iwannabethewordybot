const assert=require('node:assert/strict');
const fs=require('node:fs');
const {buildEntropyTree}=require('./entropy-wordle');
const {Scheduler,encode,decode}=require('./core.js');
const {STARTERS,startersForSolver,coloring,parseTree,buildDeck,referenceAnswers,treePath,equallyGoodGuess}=require('./loader.js');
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
    if(starter==='SLATE'){
      const pattern=coloring(starter,'ELATE');
      for(const [solver,deck] of [['olsen',d],['wordybot',wordy]]){
        const card=deck.cards[pattern];
        assert.deepEqual(card.answers,['ELATE','PLATE']);
        assert.equal(card.guess,'ELATE');
        assert(equallyGoodGuess('PLATE',card.guess,card.answers,solver,allowed));
        assert(!equallyGoodGuess('CRANE',card.guess,card.answers,solver,allowed));
        assert(!equallyGoodGuess('PLATE','ELATE',['ELATE'],solver,allowed));
        const third=Object.values(deck.thirdGuessBranches['00000']).find(branch=>branch.answers.length===2);
        const alternate=third.answers.find(answer=>answer!==third.guess);
        assert(equallyGoodGuess(alternate,third.guess,third.answers,solver,allowed));
      }
    }
    for(const candidate of [d,wordy]){
      for(const [first,groups] of Object.entries(candidate.thirdGuessBranches)){
        const card=candidate.cards[first];
        assert.deepEqual(Object.values(groups).flatMap(group=>group.answers).sort(),card.answers);
        for(const [second,group] of Object.entries(groups)){
          for(const answer of group.answers){
            const [,step,third]=candidate.lines[answer];
            assert.deepEqual(step,{guess:card.guess,pattern:second});
            assert.equal(group.guess,third?.guess??null);
          }
        }
      }
    }
    const lines=new Scheduler(d);
    const singleton=Object.values(d.cards).find(card=>card.count===1);
    const mixed=Object.values(d.cards).find(card=>card.count>1&&d.thirdGuessBranches[card.pattern]['22222']);
    const shortLines=[singleton,mixed];
    const starterSolved=d.solvedAnswer?1:0;
    assert.deepEqual(lines.lineProgress(null),{seen:starterSolved,learned:starterSolved,due:0,total:d.total});
    for(const card of shortLines){
      const first=card.pattern,total=card.count;
      assert.equal(lines.lineLearned(first,'22222'),false);
      assert.deepEqual(lines.lineProgress(first),{seen:0,learned:0,due:0,total});
      lines.introduce(first);
      assert.deepEqual(lines.lineProgress(first),{seen:0,learned:0,due:0,total});
      lines.grade(first,'again');
      assert.deepEqual(lines.lineProgress(first),{seen:1,learned:0,due:0,total});
      lines.grade(first,'easy');
      assert(lines.lineLearned(first,'22222'));
      assert.deepEqual(lines.lineProgress(first),{seen:1,learned:1,due:0,total});
    }
    assert.deepEqual(new Scheduler(d,lines.export()).lineProgress(null),
      {seen:starterSolved+2,learned:starterSolved+2,due:0,total:d.total});
    const first=d.cards['00000'].pattern;
    const branch=Object.values(d.thirdGuessBranches[first]).find(branch=>branch.guess);
    assert.equal(lines.lineLearned(first,branch.pattern),false);
    const answer=branch.answers[0],prefix=first+'/'+branch.pattern;
    const lineKey=prefix+'/'+answer,reviews=lines.lineReviews,now=1800000000;
    assert.equal(reviews.choose(null,now,{allowNew:false}),null);
    assert.deepEqual(reviews.choose(null,now,{keys:[lineKey]}),{key:lineKey,kind:'new'});
    reviews.introduce(lineKey,now);
    assert.equal(lines.lineProgress(first,now).due,1);
    assert.equal(reviews.choose(null,now,{allowNew:false}).kind,'due');
    reviews.grade(lineKey,'good',{now});
    assert.equal(reviews.state(lineKey).phase,'learning');
    assert.equal(reviews.choose(null,now,{allowNew:false}).kind,'ahead');
    assert.equal(reviews.choose(null,now+601,{allowNew:false}).kind,'due');
    reviews.grade(lineKey,'good',{now:now+601});
    assert(new Scheduler(d,lines.export()).lineLearned(first,branch.pattern,answer));
    const singleAnswerBranch=Object.values(d.thirdGuessBranches[first]).find(item=>item.guess&&item.answers.length===1);
    const singlePrefix=first+'/'+singleAnswerBranch.pattern;
    const multi=Object.values(d.thirdGuessBranches[first]).find(item=>item.guess&&item.answers.length>1);
    const multiPrefix=first+'/'+multi.pattern;
    const old=lines.export();delete old.line_reviews;old.learned_lines=[singlePrefix,multiPrefix];
    const migratedLegacy=new Scheduler(d,old);
    assert(migratedLegacy.lineLearned(first,singleAnswerBranch.pattern));
    assert(!migratedLegacy.lineLearned(first,multi.pattern));
    const oldReview={...reviews.state(lineKey)};
    old.line_reviews={...reviews.export(),deck:d.signature+':lines',
      cards:{[singlePrefix]:oldReview,[multiPrefix]:oldReview},introduction_order:[singlePrefix,multiPrefix]};
    const migrated=new Scheduler(d,old);
    assert.deepEqual(migrated.lineReviews.state(singlePrefix+'/'+singleAnswerBranch.answers[0]),oldReview);
    for(const word of multi.answers){
      const state=migrated.lineReviews.state(multiPrefix+'/'+word);
      assert.equal(state.first_seen,oldReview.first_seen);
      assert.equal(state.phase,'new');
    }
    assert.deepEqual(new Scheduler(d,migrated.export()).export(),migrated.export());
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
  assert.deepEqual(startersForSolver('gev'),['SALET']);
  assert.deepEqual(startersForSolver('olsen'),STARTERS);
  assert.deepEqual(startersForSolver('wordybot'),[...STARTERS,'custom']);
  const gevTree=parseTree(fs.readFileSync(treePath('SALET','gev'),'utf8'));
  const gev=await buildDeck(gevTree,'SALET',ref);
  assertSolverLines(gev,gevTree);
  const verifyEv=node=>{
    let answers=0,guesses=0;
    for(const [pattern,child] of Object.entries(node.map)){
      const result=typeof child==='string'?{answers:1,guesses:pattern==='22222'?0:1}:verifyEv(child);
      answers+=result.answers;
      guesses+=result.answers+result.guesses;
    }
    assert(Number.isFinite(node.ev)&&Math.abs(node.ev-guesses/answers)<1e-8);
    return {answers,guesses};
  };
  assert.equal(verifyEv(gevTree).answers,ref.size);
  assert(Object.values(gev.lines).every(line=>line.every(step=>allowed.has(step.guess))));
  assert.notEqual(gev.signature,decks.SALET.deck.signature);
  assert.throws(()=>new Scheduler(gev,decks.SALET.export()),/does not match/);
  const progress=[];
  const customTree=buildEntropyTree('CRONY',allowed,ref,value=>progress.push(value));
  const custom=await buildDeck(customTree,'CRONY',ref,{customStarter:true});
  assertSolverLines(custom,customTree);
  assert.deepEqual(custom.lines.CRONY,[{guess:'CRONY',pattern:'22222'}]);
  assert.equal(progress[0],0);
  assert.equal(progress.at(-1),99);
  assert(progress.every((value,index)=>!index||value>=progress[index-1]));
  assert.throws(()=>buildEntropyTree('ZZZZZ',allowed,ref),/Invalid Wordle/);
  console.log('PASS loader: all 13 shipped decks, a generated custom deck, GEV EV fields, and invalid tree rejection.');
  if(process.argv[2]){
    const source=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
    const original=await buildDeck(parseTree('export default '+JSON.stringify(raw(source.tree))+';'),'SLATE',ref);
    const scraped=await buildDeck(source,'SLATE',ref);
    assert.deepEqual(original,scraped);
    console.log('PASS real SLATE tree re-encoded in raw module format with the same guesses, answers and signature.');
  }
})().catch(err=>{console.error(err);process.exitCode=1});
