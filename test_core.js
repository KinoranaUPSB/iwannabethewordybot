const assert=require('node:assert/strict');
const fs=require('node:fs');
const {buildDeck,parseTree,treePath}=require('./loader.js');
const {Scheduler,Speedrun,encode,decode,DEFAULTS}=require('./core.js');

(async()=>{
  const source=fs.readFileSync(treePath('SLATE','olsen'),'utf8');
  const deck=await buildDeck(parseTree(source),'SLATE');
  const keys=Object.keys(deck.cards);
  const T=1800000000;
  assert.equal(keys.length,146);
  assert.equal(deck.total,2313);
  const ascending=new Scheduler(deck);
  ascending.setSettings({newMode:'ascending'});
  const rarest=keys.filter(key=>deck.cards[key].count===1).sort();
  assert.equal(ascending.choose(null,T).key,rarest[0]);
  ascending.introduce(rarest[0],T);
  const savedAscending=new Scheduler(deck,ascending.export());
  assert.equal(savedAscending.choose(null,T).key,rarest[1]);
  let s=new Scheduler(deck);
  s.setSettings({...DEFAULTS,newMode:'descending'});
  let p=s.choose(null,T);
  assert.equal(p.key,'00000');
  s.introduce(p.key,T);s.grade(p.key,'again',{now:T});
  assert.equal(s.state(p.key).phase,'learning');
  p=s.choose(null,T+61);assert.equal(p.kind,'due');
  p=s.choose(null,T+122);assert.equal(p.kind,'new');
  assert.equal(p.key,'00001');
  s.introduce(p.key,T);
  assert.equal(s.allowance,18);
  assert.equal(s.unlock(),0);
  assert.throws(()=>s.setSettings({...DEFAULTS,newPower:-6}),/between -5 and 8/);
  for(const k of keys.filter(k=>!s.data.cards[k]).slice(0,18))s.introduce(k,T);
  assert.equal(s.currentKeys.length,20);
  assert.equal(s.allowance,0);
  assert(s.canUnlock);
  const seen=s.seen;
  assert.deepEqual(s.data.speedrun_pass,[]);
  assert.equal(s.unlock(),20);
  assert.equal(s.unlock(),0);
  assert.equal(s.currentKeys.length,0);
  const words=new Set(Object.values(deck.cards).flatMap(c=>[c.guess,...c.answers]));
  let clock=0;
  const run=new Speedrun(seen,deck.cards,words,()=>clock,()=>0.1);
  assert.equal(run.submit('ZZZZZ'),'invalid');
  while(!run.completed){clock+=1;run.submit(deck.cards[run.current].guess);}
  assert.equal(run.elapsed,20);
  assert(s.recordRun(run.keys,run.elapsed).full);
  assert.equal(s.best(seen),20);
  assert.equal(s.queues(T+10000).due.length,0);
  s.scope('all');assert.equal(s.queues(T+10000).due.length,20);
  s.scope('current');assert.equal(s.choose(null,T).kind,'new');
  const next=keys.find(k=>!s.data.cards[k]);s.introduce(next,T);s.note(next,'unicode 🟩 日本語');
  s.scope('custom',[1]);
  assert.deepEqual(s.queues(T).due.filter(k=>k===next),[]);
  assert(!s.canIntroduce);
  s.scope('custom',[2]);
  assert.deepEqual(s.queues(T).due,[next]);
  assert.equal(s.choose(null,T-1).kind,'new');
  s.scope('custom',[2,1,2]);
  assert.deepEqual(s.practiceKeys,[...seen,next]);
  s.scope('custom',[]);
  assert.equal(s.choose(null,T),null);
  s.scope('custom',[1]);
  const before=s.state(next).note;s.swap(s.seen[0],next);assert.equal(s.assignments[next],1);assert.equal(s.state(next).note,before);
  assert(s.practiceKeys.includes(next));
  const roundtrip=new Scheduler(deck,decode(encode(s.export())));
  assert.deepEqual(roundtrip.export(),s.export());
  const legacy=s.export();delete legacy.practice_sets;delete legacy.set_size;delete legacy.set_sizes;legacy.practice_scope='all';
  assert.equal(new Scheduler(deck,legacy).practiceKeys.length,21);

  const resized=new Scheduler(deck);
  resized.setSize(4);
  for(const key of keys.slice(0,3))resized.introduce(key,T);
  resized.setSize(2);
  assert.deepEqual(resized.data.set_sizes,[3]);
  assert(resized.canUnlock);
  assert.equal(resized.unlock(),2);
  resized.introduce(keys[3],T);
  resized.setSize(5);
  assert.deepEqual(resized.data.set_sizes,[3,5]);
  assert.equal(resized.allowance,4);
  resized.scope('custom',[2]);
  const restored=new Scheduler(deck,resized.export());
  assert.deepEqual(restored.sets,[keys.slice(0,3),[keys[3]]]);
  assert.equal(restored.assignments[keys[3]],2);
  assert.deepEqual(restored.practiceKeys,[keys[3]]);
  assert.throws(()=>restored.setSize(0),/whole number/);
  assert.throws(()=>new Scheduler(deck,{...resized.export(),set_sizes:[6,2]}),/Invalid progress set sizes/);

  const weightDraft=restored.validateSettings({...DEFAULTS,newPower:-2,reviewPower:-2});
  const rare=keys.find(k=>deck.cards[k].count===1),common=keys.find(k=>deck.cards[k].count===10);
  assert.equal(restored.newWeight(rare,weightDraft)/restored.newWeight(common,weightDraft),100);
  assert.equal(restored.reviewWeight(rare,weightDraft.reviewPower)/restored.reviewWeight(common,weightDraft.reviewPower),100);
  assert.deepEqual(restored.data.web_settings,DEFAULTS);
  for(const mode of ['custom','customDescending']){
    const oldSettings={...resized.export(),web_settings:{...weightDraft,newMode:mode,expression:'1/count'}};
    const migrated=new Scheduler(deck,oldSettings);
    assert.deepEqual(migrated.export(),{...resized.export(),web_settings:weightDraft});
  }

  const lineReviews=new Scheduler(deck,null,()=>0).lineReviews;
  const ambry=Object.values(deck.cards).find(card=>card.guess==='AMBRY').pattern;
  const dilly=Object.values(deck.cards).find(card=>card.guess==='DILLY').pattern;
  const ambryLines=lineReviews.keys.filter(key=>key.startsWith(ambry+'/')).slice(0,2);
  const dillyLine=lineReviews.keys.find(key=>key.startsWith(dilly+'/'));
  for(const key of [...ambryLines,dillyLine])lineReviews.grade(key,'easy',{now:T});
  assert.deepEqual(lineReviews.choose(null,T,{keys:ambryLines}),{key:ambryLines[0],kind:'ahead'});
  for(let turn=0;turn<2;turn++){
    assert.deepEqual(lineReviews.choose(null,T,{keys:[dillyLine]}),{key:dillyLine,kind:'ahead'});
  }
  assert.deepEqual(lineReviews.choose(null,T,{keys:ambryLines}),{key:ambryLines[1],kind:'ahead'});

  const allSets=new Scheduler(deck);
  for(const [i,key] of keys.entries()){
    if(i>0&&i%20===0)assert.equal(allSets.unlock(),Math.min(20,keys.length-i));
    allSets.introduce(key,T);
  }
  assert.equal(allSets.currentLimit,6);
  assert.equal(allSets.unlock(),0);
  console.log('PASS core: weights, order, same-day set unlocks, custom practice pools, speedruns, swap and UTF-8 Base64.');
  if(process.argv[2]){
   const old=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
   const imported=new Scheduler(deck,old);
   assert.deepEqual(imported.data.introduction_order,old.introduction_order);
   for(const k of old.introduction_order)assert.deepEqual(imported.data.cards[k],old.cards[k]);
   assert.deepEqual(imported.data.speedrun_bests,old.speedrun_bests);
   assert.deepEqual(imported.data.speedrun_pass,old.speedrun_pass.slice().sort());
   console.log('PASS real desktop progress migration: '+imported.seen.length+' cards, notes, grades and records.');
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
