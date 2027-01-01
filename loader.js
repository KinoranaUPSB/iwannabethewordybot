(function(root){
  'use strict';
  const STARTERS=['SALET','REAST','CRATE','TRACE','SLATE','CRANE'];
  const SOLVERS={olsen:'Olsen',wordybot:'WordyBot',gev:'GEV'};
  const CUSTOM_STARTER='custom';
  const startersForSolver=solver=>solver==='gev'?['SALET']:solver==='wordybot'?[...STARTERS,CUSTOM_STARTER]:STARTERS;
  const filename=starter=>starter.toLowerCase()+'.tree.total.js';
  const treePath=(starter,solver)=>'data/'+solver+'/'+filename(starter);
  const word=value=>{
    if(typeof value!=='string'||!(/^[a-z]{5}$/i.test(value)))throw Error('Invalid five-letter word in tree.');
    return value.toUpperCase();
  };
  function coloring(guess,answer){
    const c=Array(5).fill('0'), left={};
    for(let i=0;i<5;i++)if(guess[i]===answer[i])c[i]='2';else left[answer[i]]=(left[answer[i]]||0)+1;
    for(let i=0;i<5;i++)if(c[i]!=='2'&&left[guess[i]]>0){c[i]='1';left[guess[i]]--;}
    return c.join('');
  }
  function answerGroups(guess,answers){
    const groups=new Map();
    for(const answer of answers){
      const pattern=coloring(guess,answer);
      if(!groups.has(pattern))groups.set(pattern,[]);
      groups.get(pattern).push(answer);
    }
    return groups;
  }
  function entropyScore(groups){
    let cost=0;
    for(const group of groups.values())cost+=group.length*Math.log2(group.length);
    return (groups.has('22222')?1:0)-cost;
  }
  const unsolvedGroups=groups=>[...groups].filter(([pattern])=>pattern!=='22222').map(([,words])=>words);
  const minimumCost=words=>2*words.length-1;
  const lowerCost=(count,groups)=>count+groups.reduce((sum,words)=>sum+minimumCost(words),0);
  function totalTreeSearch(allowed){
    const memo=new Map();
    function totalCost(count,groups,limit=Infinity){
      let cost=lowerCost(count,groups);
      for(const words of groups){
        if(cost>limit)return Infinity;
        cost+=best(words).cost-minimumCost(words);
      }
      return cost;
    }
    function best(words){
      const n=words.length;
      if(n<=2)return {guess:words[0],cost:minimumCost(words)};
      const key=words.join(','),cached=memo.get(key);
      if(cached)return cached;
      let result={guess:words[0],cost:n*(n+1)/2};
      const candidates=new Set(words);
      const probes=n===3?candidates:new Set([...words,...allowed]);
      for(const probe of probes){
        if(result.cost<=2*n&&!candidates.has(probe))break;
        const groups=unsolvedGroups(answerGroups(probe,words));
        if(groups.some(group=>group.length===n))continue;
        const cost=totalCost(n,groups,result.cost-1);
        if(cost<result.cost)result={guess:probe,cost};
        if(result.cost===minimumCost(words))break;
      }
      memo.set(key,result);
      return result;
    }
    return {totalCost,best};
  }
  function equallyGoodGuess(guess,expected,answers,solver,allowed,expectedUpperBound=Infinity){
    if(guess===expected)return true;
    if(answers.length<=1)return false;
    const proposed=answerGroups(guess,answers),original=answerGroups(expected,answers);
    if(solver==='wordybot'){
      return Math.abs(entropyScore(proposed)-entropyScore(original))<=answers.length*1e-12;
    }
    const proposedGroups=unsolvedGroups(proposed),originalGroups=unsolvedGroups(original);
    if(proposedGroups.some(group=>group.length===answers.length))return false;
    const groupKey=groups=>groups.map(words=>words.join(',')).sort().join('/');
    if(groupKey(proposedGroups)===groupKey(originalGroups))return true;
    if(lowerCost(answers.length,proposedGroups)>expectedUpperBound)return false;
    const {totalCost}=totalTreeSearch(allowed);
    proposedGroups.sort((a,b)=>b.length-a.length);
    const cost=totalCost(answers.length,proposedGroups,expectedUpperBound);
    return Number.isFinite(cost)&&totalCost(answers.length,originalGroups,cost)===cost;
  }
  function nextOptimalGuess(answers,solver,allowed){
    if(answers.length<=2)return answers[0];
    if(solver!=='wordybot')return totalTreeSearch(allowed).best(answers).guess;
    let guess=answers[0],bestScore=-Infinity;
    const sorted=answers.slice().sort();
    for(const probe of new Set([...sorted,...[...allowed].sort()])){
      const score=entropyScore(answerGroups(probe,answers));
      if(score>bestScore+answers.length*1e-12){guess=probe;bestScore=score;}
      if(bestScore===1)break;
    }
    return guess;
  }
  function parseLiteral(source){
    let i=0;
    const ws=()=>{while(i<source.length){const m=source.slice(i).match(/^(?:\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)/);if(!m)break;i+=m[0].length;}};
    const take=ch=>{ws();if(source[i]===ch){i++;return true;}return false;};
    const fail=()=>{throw Error('Unsupported tree data near character '+i+'. Expected a data-only export default object.');};
    function str(){
      ws();const q=source[i++];let s='';
      while(i<source.length){const c=source[i++];if(c===q)return s;if(c==='\\'){const e=source[i++];if(e==='u'){const h=source.slice(i,i+4);if(!/^[0-9a-f]{4}$/i.test(h))fail();s+=String.fromCharCode(parseInt(h,16));i+=4;}else if(e==='n')s+='\n';else if(e==='r')s+='\r';else if(e==='t')s+='\t';else if(['"',"'",'\\','/'].includes(e))s+=e;else fail();}else s+=c;}fail();
    }
    function value(depth=0){
      if(depth>100)throw Error('Tree nested too deeply.');
      ws();const ch=source[i];
      if(ch==='"'||ch==="'")return str();
      if(take('{')){
        const o=Object.create(null);if(take('}'))return o;
        while(true){ws();let key;if(source[i]==='"'||source[i]==="'")key=str();else{const m=source.slice(i).match(/^(?:[A-Za-z_$][\w$]*|\d+)/);if(!m)fail();key=m[0];i+=key.length;}if(!take(':')||Object.hasOwn(o,key))fail();o[key]=value(depth+1);if(take('}'))return o;if(!take(','))fail();if(take('}'))return o;}
      }
      if(take('[')){const a=[];if(take(']'))return a;while(true){a.push(value(depth+1));if(take(']'))return a;if(!take(','))fail();if(take(']'))return a;}}
      const m=source.slice(i).match(/^(?:true\b|false\b|null\b|-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)/);
      if(!m)fail();i+=m[0].length;return m[0]==='true'?true:m[0]==='false'?false:m[0]==='null'?null:Number(m[0]);
    }
    const result=value();ws();take(';');ws();if(i!==source.length)fail();return result;
  }
  function parseTree(text){
    const source=text.replace(/^\uFEFF/,'').trim().replace(/^(?:\/\/[^\r\n]*\s*|\/\*[\s\S]*?\*\/\s*)*/,'').replace(/^export\s+default\s+/,'').trim();
    try{return JSON.parse(source.replace(/;\s*$/,''));}catch{return parseLiteral(source);}
  }
  function referenceAnswers(deck){return new Set([...Object.values(deck.cards).flatMap(c=>c.answers),...(deck.solvedAnswer?[deck.solvedAnswer]:[])]);}
  async function signature(cards){
    const triples=Object.keys(cards).sort().map(k=>[k,cards[k].guess,cards[k].count]);
    const bytes=new TextEncoder().encode(JSON.stringify(triples).replaceAll(',',', '));
    const hash=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
  }
  async function buildDeck(tree,starter,reference,{customStarter=false}={}){
    if(customStarter)word(starter);
    else if(!STARTERS.includes(starter))throw Error('Unknown starter.');
    function convert(n){
      if(n.terminal)return word(n.guess);
      const map={};
      for(const [key,b] of Object.entries(n.branches||{}))map[key]=b.solved?word(b.answer||n.guess):convert(b.next);
      return {guess:n.guess,map};
    }
    if(tree?.tree)tree=convert(tree.tree);
    if(!tree||word(tree.guess)!==starter)throw Error('This tree is not for '+starter+'.');
    function branches(n){if(!n.map||typeof n.map!=='object'||Array.isArray(n.map)||!Object.keys(n.map).length)throw Error('Missing tree branches.');return Object.entries(n.map);}
    const lines=Object.create(null);
    function collect(n,line){
      if(typeof n==='string'){
        const answer=word(n);
        lines[answer]=line.at(-1).pattern==='22222'?line:[...line,{guess:answer,pattern:'22222'}];
        return [answer];
      }
      if(line.length>31||!n||typeof n!=='object')throw Error('Invalid tree node.');
      const guess=word(n.guess),result=[];
      for(const [key,child] of branches(n)){
        if(!/^[012]{5}$/.test(key))throw Error('Invalid feedback key: '+key);
        const list=collect(child,[...line,{guess,pattern:key}]);
        if(list.some(a=>coloring(guess,a)!==key))throw Error('Tree feedback mismatch at '+guess+' / '+key+'.');
        result.push(...list);
      }
      return result;
    }
    const cards={},answers=new Set();let solvedAnswer=null;
    for(const [pattern,child] of branches(tree)){
      if(!/^[012]{5}$/.test(pattern))throw Error('Invalid feedback key: '+pattern);
      const list=collect(child,[{guess:starter,pattern}]).sort();
      for(const a of list){if(coloring(starter,a)!==pattern||answers.has(a))throw Error('Duplicate or inconsistent answer: '+a);answers.add(a);}
      if(pattern==='22222'){if(list.length!==1||list[0]!==starter)throw Error('Invalid solved branch.');solvedAnswer=starter;continue;}
      cards[pattern]={pattern,guess:word(typeof child==='string'?child:child.guess),count:list.length,answers:list};
    }
    if(reference&&(answers.size!==reference.size||[...answers].some(a=>!reference.has(a))))throw Error('This tree must contain the '+reference.size+' answers in wordle_answers.txt.');
    const thirdGuessBranches=Object.create(null);
    for(const [pattern,card] of Object.entries(cards)){
      const groups=thirdGuessBranches[pattern]=Object.create(null);
      for(const answer of card.answers){
        const [,second,third]=lines[answer];
        const group=groups[second.pattern]??={pattern:second.pattern,guess:third?.guess??null,answers:[]};
        group.answers.push(answer);
      }
    }
    const deck={starter,signature:await signature(cards),total:answers.size,cards,solvedAnswer,lines,thirdGuessBranches};
    if(typeof tree.previousSignature==='string'&&/^[a-f0-9]{64}$/.test(tree.previousSignature))deck.previousSignature=tree.previousSignature;
    return deck;
  }
  root.TrainerDeck={STARTERS,SOLVERS,CUSTOM_STARTER,startersForSolver,filename,treePath,coloring,parseTree,buildDeck,referenceAnswers,signature,equallyGoodGuess,nextOptimalGuess};
  if(typeof module!=='undefined')module.exports=root.TrainerDeck;
})(globalThis);
