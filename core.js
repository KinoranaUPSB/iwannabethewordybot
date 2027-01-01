(function (root) {
  'use strict';
  const DAY = 86400, BATCH = 20;
  const DEFAULTS = { newMode: 'weighted', newPower: 1.1, reviewPower: 0.75 };
  const defaultReview = () => ({first_seen:'',due:0,phase:'new',step:0,interval:0,ease:2.3,attempts:0,correct:0,streak:0,lapses:0,note:''});
  const today = (now) => { const d=new Date(now*1000); return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-'); };
  const bounded=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
  const sameSet=(a,b)=>a.length===b.length && new Set(a).size===a.length && a.every(k=>b.includes(k));
  const membershipKey=keys=>[...new Set(keys)].sort().join(',');
  const clone = x => JSON.parse(JSON.stringify(x));
  const validNumber=(x,lo=0,hi=Number.MAX_VALUE)=>typeof x==='number' && Number.isFinite(x) && x>=lo && x<=hi;
  const timestamp=()=>Date.now()/1000;

  class Scheduler {
    constructor(deck, saved=null, rng=Math.random){
      this.deck=deck;this.cards=deck.cards;this.keys=Object.keys(this.cards);this.rng=rng;
      const counts=this.keys.map(k=>this.cards[k].count).sort((a,b)=>a-b);
      this.median=(counts[Math.floor((counts.length-1)/2)]+counts[Math.floor(counts.length/2)])/2;
      this.reviewed=new Set();this.preferNew=true;
      const firstSet=Math.min(BATCH,this.keys.length);
      this.data={version:2,deck:deck.signature,practice_scope:'current',practice_sets:[1],introduction_order:[],speedrun_pass:[],speedrun_bests:{},set_size:firstSet,set_sizes:[firstSet],unlocked_total:firstSet,cards:{},web_settings:{...DEFAULTS}};
      if(saved) this.import(saved);
      else{this.setSettings(DEFAULTS);this.initLineReviews();}
    }
    import(raw){
      const {signature,previousSignature}=this.deck;
      const matchingDeck=raw?.deck===signature||(previousSignature&&raw?.deck===previousSignature);
      if(!raw||!matchingDeck||![1,2].includes(raw.version)||!raw.cards||typeof raw.cards!=='object'||Array.isArray(raw.cards)) throw Error('Progress file does not match the selected starter and tree version.');
      const seen={}, order=[], stateKeys=Object.keys(raw.cards);
      for(const k of stateKeys){
        if(!Object.hasOwn(this.cards,k)) throw Error('Unknown card '+k);
        const src=raw.cards[k];if(!src||typeof src!=='object') throw Error('Invalid card state.');
        const s=defaultReview();
        for(const name of ['due','step','interval','ease','attempts','correct','streak','lapses']){
          const value=src[name]??s[name]; if(!validNumber(value)) throw Error('Invalid review number: '+name);s[name]=value;
        }
        if(!/^\d{4}-\d{2}-\d{2}$/.test(src.first_seen||'')) throw Error('Invalid first-seen date for '+k);
        if(!['new','learning','review'].includes(src.phase)) throw Error('Invalid review phase.');
        if(src.note!==undefined&&typeof src.note!=='string')throw Error('Invalid hint.');
        s.first_seen=src.first_seen;s.phase=src.phase;s.note=src.note||'';seen[k]=s;
      }
      for(const k of Array.isArray(raw.introduction_order)?raw.introduction_order:[]) if(Object.hasOwn(seen,k)&&!order.includes(k))order.push(k);
      for(const k of stateKeys.sort((a,b)=>seen[a].first_seen.localeCompare(seen[b].first_seen)))if(!order.includes(k))order.push(k);
      const limit=raw.version===1?Math.min(this.keys.length,Math.max(BATCH,Math.ceil(order.length/BATCH)*BATCH)):raw.unlocked_total;
      if(!Number.isInteger(limit)||limit<order.length||limit>this.keys.length||limit<=0)throw Error('Invalid unlocked-set allowance.');
      const size=raw.set_size??Math.min(BATCH,this.keys.length);
      const sizes=raw.set_sizes===undefined?Array.from({length:Math.ceil(limit/BATCH)},(_,i)=>Math.min(BATCH,limit-i*BATCH)):raw.set_sizes;
      if(raw.set_sizes===undefined&&limit!==this.keys.length&&limit%BATCH!==0)throw Error('Invalid unlocked-set allowance.');
      if(!this.validSetSize(size)||!Array.isArray(sizes)||!sizes.length||sizes.some(n=>!this.validSetSize(n))||
        sizes.reduce((sum,n)=>sum+n,0)!==limit||limit-sizes.at(-1)>order.length)throw Error('Invalid progress set sizes.');
      const bests={};
      for(const [k,v] of Object.entries(raw.speedrun_bests||{})){
        const members=k.split(',');
        if(validNumber(v)&&members.every(x=>Object.hasOwn(this.cards,x))&&membershipKey(members)===k)bests[k]=v;
      }
      this.data={version:2,deck:this.deck.signature,practice_scope:['all','custom'].includes(raw.practice_scope)?raw.practice_scope:'current',
        practice_sets:this.normalizePracticeSets(raw.practice_sets,sizes.length),
        introduction_order:order,speedrun_pass:[...new Set((Array.isArray(raw.speedrun_pass)?raw.speedrun_pass:[]).filter(k=>Object.hasOwn(seen,k)))].sort(),
        speedrun_bests:bests,set_size:size,set_sizes:[...sizes],unlocked_total:limit,cards:seen,web_settings:{...DEFAULTS}};
      const settings={...raw.web_settings};
      if(['custom','customDescending'].includes(settings.newMode))settings.newMode='weighted';
      this.setSettings(settings);
      this.initLineReviews(raw.line_reviews,raw.learned_lines);
      this.reviewed.clear();this.preferNew=true;
    }
    initLineReviews(saved,legacy){
      this.lineReviews=null;
      if(!this.deck.thirdGuessBranches)return;
      const cards={},branchKeys={};
      for(const [first,branches] of Object.entries(this.deck.thirdGuessBranches)){
        for(const branch of Object.values(branches)){
          if(!branch.guess)continue;
          const prefix=first+'/'+branch.pattern;
          branchKeys[prefix]=branch.answers.map(answer=>prefix+'/'+answer);
          for(const key of branchKeys[prefix])cards[key]={count:1};
        }
      }
      const size=Object.keys(cards).length;
      if(!size)return;
      const signature=this.deck.signature+':answer-lines';
      const previousSignature=this.deck.previousSignature?this.deck.previousSignature+':answer-lines':undefined;
      if(saved&&(saved.deck===this.deck.signature+':lines'||
        this.deck.previousSignature&&saved.deck===this.deck.previousSignature+':lines')){
        const migrated={};
        const order=[...new Set([...(Array.isArray(saved.introduction_order)?saved.introduction_order:[]),...Object.keys(saved.cards??{})])];
        for(const prefix of order){
          const keys=branchKeys[prefix],state=saved.cards?.[prefix];
          if(!keys||!state)continue;
          for(const key of keys)migrated[key]=keys.length===1?state:{...defaultReview(),first_seen:state.first_seen,due:state.due};
        }
        saved={...saved,deck:signature,cards:migrated,introduction_order:Object.keys(migrated),
          set_size:size,set_sizes:[size],unlocked_total:size};
      }
      const reviews=new Scheduler({cards,signature,previousSignature},saved,this.rng);
      reviews.data.set_size=size;reviews.data.set_sizes=[size];reviews.data.unlocked_total=size;
      reviews.scope('all');
      this.lineReviews=reviews;
      if(!saved&&Array.isArray(legacy)){
        for(const prefix of new Set(legacy)){
          const keys=branchKeys[prefix];
          if(!keys)continue;
          for(const key of keys){
            if(keys.length===1)reviews.grade(key,'easy');
            else reviews.introduce(key);
          }
        }
      }
    }
    export(){
      const data=clone(this.data);
      if(this.lineReviews)data.line_reviews=this.lineReviews.export();
      return data;
    }
    state(k){return this.data.cards[k]||defaultReview();}
    lineReviewState(first,branch,answer){
      if(branch.guess)return this.lineReviews?.state(first+'/'+branch.pattern+'/'+answer);
      const state=this.state(first);
      // The opener's feedback is visible before the second guess is reviewed.
      return state.attempts>0||state.phase!=='new'?state:undefined;
    }
    lineLearned(first,second,answer){
      const branch=this.deck.thirdGuessBranches?.[first]?.[second];
      return Boolean(branch&&(answer?[answer]:branch.answers).every(word=>
        branch.answers.includes(word)&&this.lineReviewState(first,branch,word)?.phase==='review'));
    }
    lineProgress(first,now=timestamp()){
      const groups=this.deck.thirdGuessBranches??{},global=first===null;
      const starters=global?Object.keys(groups):[first];
      const solved=(global||first==='22222')&&this.deck.solvedAnswer?1:0;
      let seen=solved,learned=solved,due=0,total=solved;
      for(const starter of starters){
        for(const branch of Object.values(groups[starter]??{})){
          for(const answer of branch.answers){
            total++;
            const state=this.lineReviewState(starter,branch,answer);
            if(!state?.first_seen)continue;
            seen++;
            if(state.phase==='review')learned++;
            if(branch.guess&&state.due<=now)due++;
          }
        }
      }
      return {seen,learned,due,total};
    }
    get seen(){return this.data.introduction_order.slice();}
    get currentNumber(){return this.data.set_sizes.length;}
    get currentKeys(){return this.data.introduction_order.slice(this.data.unlocked_total-this.currentLimit);}
    get currentLimit(){return this.data.set_sizes.at(-1);}
    get sets(){
      const order=this.data.introduction_order;
      let start=0;
      return this.data.set_sizes.map(size=>{
        const end=start+size, group=order.slice(start,end);
        start=end;
        return group;
      }).filter(group=>group.length);
    }
    get assignments(){return Object.fromEntries(this.sets.flatMap((keys,i)=>keys.map(k=>[k,i+1])));}
    get allowance(){return this.data.unlocked_total-this.seen.length;}
    get canUnlock(){return this.allowance===0&&this.data.unlocked_total<this.keys.length;}
    get practiceKeys(){
      if(this.data.practice_scope==='current')return this.currentKeys;
      if(this.data.practice_scope==='all')return this.seen;
      const sets=this.sets;
      return this.data.practice_sets.flatMap(n=>sets[n-1]||[]);
    }
    get canIntroduce(){return this.allowance>0&&(this.data.practice_scope!=='custom'||this.data.practice_sets.includes(this.currentNumber));}
    normalizePracticeSets(sets,current){
      if(!Array.isArray(sets))return [current];
      return [...new Set(sets.filter(n=>Number.isInteger(n)&&n>=1&&n<=current))].sort((a,b)=>a-b);
    }
    scope(scope,sets=this.data.practice_sets){
      if(!['current','all','custom'].includes(scope))throw Error('Invalid pool');
      this.data.practice_scope=scope;this.data.practice_sets=this.normalizePracticeSets(sets,this.currentNumber);
      this.reviewed.clear();this.preferNew=true;
    }
    validSetSize(size){return Number.isInteger(size)&&size>=1&&size<=this.keys.length;}
    setSize(size){
      if(!this.validSetSize(size))throw Error('Enter a whole number from 1 to '+this.keys.length+'.');
      this.data.set_size=size;
      if(this.allowance){
        const start=this.data.unlocked_total-this.currentLimit;
        const count=Math.min(this.keys.length-start,Math.max(size,this.currentKeys.length));
        this.data.set_sizes[this.currentNumber-1]=count;
        this.data.unlocked_total=start+count;
      }
    }
    unlock(){
      if(!this.canUnlock)return 0;
      const count=Math.min(this.data.set_size,this.keys.length-this.data.unlocked_total);
      this.data.set_sizes.push(count);this.data.unlocked_total+=count;
      this.reviewed.clear();this.preferNew=true;
      return count;
    }
    swap(a,b){const assignments=this.assignments;if(!assignments[a]||!assignments[b]||assignments[a]===assignments[b])throw Error('Select two introduced cards from different sets.');
      const order=this.data.introduction_order,i=order.indexOf(a),j=order.indexOf(b);[order[i],order[j]]=[order[j],order[i]];this.reviewed.clear();}
    note(key,value){if(!this.data.cards[key])throw Error('Not introduced.');this.data.cards[key].note=String(value).trim();}
    recordRun(keys,seconds){if(!keys.length||!keys.every(k=>this.seen.includes(k))||new Set(keys).size!==keys.length||!validNumber(seconds))throw Error('Invalid completed run.');
      const key=membershipKey(keys), old=this.data.speedrun_bests[key], record=old===undefined||seconds<old;
      if(record)this.data.speedrun_bests[key]=seconds;
      const full=sameSet(keys,this.seen);if(full)this.data.speedrun_pass=[...keys].sort();
      return {full,record,best:this.data.speedrun_bests[key]};}
    best(keys){return this.data.speedrun_bests[membershipKey(keys)];}
    validateSettings(settings){
      const {newMode,newPower,reviewPower}={...DEFAULTS,...settings};
      if(!['weighted','descending','ascending'].includes(newMode))throw Error('Unknown introduction mode.');
      if(!validNumber(newPower,-5,8)||!validNumber(reviewPower,-5,8))throw Error('Weight exponents must be between -5 and 8.');
      return {newMode,newPower,reviewPower};
    }
    setSettings(settings){
      this.data.web_settings=this.validateSettings(settings);
    }
    newWeight(key,settings=this.data.web_settings){
      const count=this.cards[key].count;
      if(settings.newMode==='descending')return count;
      if(settings.newMode==='ascending')return 1/count;
      return count**settings.newPower;
    }
    reviewWeight(key,power=this.data.web_settings.reviewPower){return this.cards[key].count**power;}
    queues(now=timestamp(),keys=null){
      const unseen=(keys??this.keys).filter(k=>!this.data.cards[k]);
      const eligible=keys?keys.filter(k=>this.data.cards[k]):this.practiceKeys;
      return {due:eligible.filter(k=>this.state(k).due<=now),future:eligible.filter(k=>this.state(k).due>now),unseen,allowance:this.allowance};
    }
    choose(previous=null,now=timestamp(),{keys=null,allowNew=true}={}){
      const {due,future,unseen}=this.queues(now,keys),alternate=this.data.practice_scope==='current';
      const canNew=allowNew&&this.canIntroduce&&unseen.length>0;
      let pool,kind;
      if(alternate&&canNew&&this.preferNew){pool=unseen;kind='new';}
      else if(due.length){pool=due;kind='due';}
      else if(canNew){pool=unseen;kind='new';}
      else if(future.length){
        pool=future.filter(k=>!this.reviewed.has(k));
        if(!pool.length){
          if(keys===null)this.reviewed.clear();
          else for(const key of future)this.reviewed.delete(key);
          pool=future;
        }
        kind='ahead';
      }
      else return null;
      if(pool.length>1&&pool.includes(previous))pool=pool.filter(k=>k!==previous);
      if(kind==='due'){const urgent=pool.filter(k=>now-this.state(k).due>=DAY);if(urgent.length)pool=urgent;}
      const settings=this.data.web_settings;
      let key;
      if(kind==='new'&&settings.newMode!=='weighted'){
        key=pool.slice().sort((a,b)=>this.newWeight(b)-this.newWeight(a)||a.localeCompare(b))[0];
      }else{
        const weights=pool.map(k=>{
          if(kind==='new')return this.newWeight(k);
          let w=this.reviewWeight(k),s=this.state(k);
          if(kind==='due'){w*=1+Math.min(10,Math.max(0,now-s.due)/DAY);if(s.phase==='learning')w*=3;}
          if(kind==='ahead'&&s.phase!=='review')w*=2;
          return w;
        });
        key=weightedChoice(pool,weights,this.rng);
      }
      if(kind==='ahead')this.reviewed.add(key);
      if(alternate)this.preferNew=kind!=='new';
      return {key,kind};
    }
    introduce(key,now=timestamp()){
      if(!Object.hasOwn(this.cards,key))throw Error('Unknown card.');
      if(this.data.cards[key])return;
      if(this.allowance<=0)throw Error('Current set is full.');
      this.data.cards[key]={...defaultReview(),first_seen:today(now),due:now};this.data.introduction_order.push(key);
    }
    practiceOnly(k,ahead){return ahead&&this.state(k).phase==='review';}
    grade(key,rating,{ahead=false,now=timestamp(),commit=true}={}){
      if(!['again','hard','good','easy'].includes(rating))throw Error('Unknown rating.');
      const old=this.state(key),s={...old};
      if(this.practiceOnly(key,ahead)&&rating!=='again')return {state:s,delay:Math.max(0,s.due-now)};
      if(!s.first_seen){if(this.allowance<=0)throw Error('Current set is full.');s.first_seen=today(now);}
      s.attempts++;
      const factor=bounded((this.cards[key].count/this.median)**(-.20),.55,1.4);
      let delay;
      if(rating==='again'){
        if(s.phase==='review'){s.lapses++;s.interval=Math.max(1,s.interval*.5);s.ease=Math.max(1.3,s.ease-.2);}
        s.streak=0;s.phase='learning';s.step=0;delay=60;
      }else{
        s.correct++;s.streak++;
        if(s.phase==='new'||s.phase==='learning'){
          if(rating==='hard'){s.phase='learning';delay=s.step===0?300:600;}
          else if(rating==='good'&&s.step===0){s.phase='learning';s.step=1;delay=600;}
          else{s.phase='review';s.step=0;s.interval=Math.max(s.interval,rating==='easy'?4:1);delay=Math.min(120,s.interval*factor)*DAY;}
        }else{
          let growth;
          if(rating==='hard'){s.ease=Math.max(1.3,s.ease-.15);growth=1.2;}
          else if(rating==='good')growth=s.ease;
          else{s.ease=Math.min(3.2,s.ease+.15);growth=s.ease*1.3;}
          s.interval=Math.min(120/factor,Math.max(1,s.interval*growth));delay=Math.min(120,s.interval*factor)*DAY;
        }
      }
      s.due=now+delay;
      if(commit){this.data.cards[key]=s;if(!old.first_seen)this.data.introduction_order.push(key);}
      return {state:s,delay};
    }
  }
  function weightedChoice(pool,weights,rng=Math.random){
    const max=Math.max(...weights);
    if(!(max>0))return pool[Math.floor(rng()*pool.length)];
    const norm=weights.map(x=>x/max);let target=rng()*norm.reduce((a,b)=>a+b,0);
    for(let i=0;i<pool.length;i++){target-=norm[i];if(target<0)return pool[i];}
    return pool[pool.length-1];
  }
  class Speedrun {
    constructor(keys,cards,allowed,clock=()=>performance.now()/1000,rng=Math.random){
      this.keys=[...new Set(keys)];if(!this.keys.length)throw Error('Choose at least one set.');
      for(let i=this.keys.length-1;i>0;i--){let j=Math.floor(rng()*(i+1));[this.keys[i],this.keys[j]]=[this.keys[j],this.keys[i]];}
      this.cards=cards;this.allowed=allowed;this.clock=clock;this.started=clock();this.finished=null;this.index=0;this.failed=false;this.completed=false;
    }
    get current(){return this.keys[this.index];}
    get elapsed(){return (this.finished??this.clock())-this.started;}
    submit(word){
      if(this.failed||this.completed)return 'finished';
      word=String(word).trim().toUpperCase();
      if(!/^[A-Z]{5}$/.test(word)||!this.allowed.has(word))return 'invalid';
      if(word!==this.cards[this.current].guess){this.failed=true;this.finished=this.clock();return 'wrong';}
      this.index++;
      if(this.index===this.keys.length){this.completed=true;this.finished=this.clock();return 'complete';}
      return 'correct';
    }
  }
  function encode(data){
    const bytes=new TextEncoder().encode(JSON.stringify(data));let binary='';
    for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return btoa(binary);
  }
  function decode(input){
    const s=String(input).trim();if(!s)throw Error('Paste a progress export.');
    if(s.length>4_000_000)throw Error('Progress export is too large.');
    if(s.startsWith('{'))return JSON.parse(s);
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(s.replace(/\s/g,'')),x=>x.charCodeAt(0))));
  }
  function formatTime(seconds){if(seconds===undefined||seconds===null)return '—';const cs=Math.round(seconds*100);return String(Math.floor(cs/6000)).padStart(2,'0')+':'+String(Math.floor(cs/100)%60).padStart(2,'0')+'.'+String(cs%100).padStart(2,'0');}
  function duration(seconds){return seconds<60?Math.max(1,Math.ceil(seconds))+'s':seconds<3600?Math.ceil(seconds/60)+'m':seconds<DAY?(seconds/3600).toFixed(1)+'h':(seconds/DAY).toFixed(1)+'d';}
  const api={Scheduler,Speedrun,weightedChoice,encode,decode,formatTime,duration,DEFAULTS,BATCH,DAY};
  root.SlateCore=api;if(typeof module!=='undefined')module.exports=api;
})(globalThis);
