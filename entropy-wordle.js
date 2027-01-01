(function(root){
  'use strict';
  const patterns=243,green=242,powers=[81,27,9,3,1];
  function encodeWords(words){
    return Uint8Array.from(words.join(''),letter=>letter.charCodeAt(0));
  }
  function feedbackCode(guesses,g,answers,a){
    let used=0,greens=0,code=0;
    for(let i=0;i<5;i++){
      if(guesses[g+i]!==answers[a+i])continue;
      used|=1<<i;greens|=1<<i;code+=2*powers[i];
    }
    for(let i=0;i<5;i++){
      if(greens&(1<<i))continue;
      for(let j=0;j<5;j++){
        if((used&(1<<j))||guesses[g+i]!==answers[a+j])continue;
        used|=1<<j;code+=powers[i];break;
      }
    }
    return code;
  }
  function buildEntropyTree(starter,allowed,reference,onProgress=()=>{}){
    const answers=[...new Set(reference)].sort();
    const guesses=[...new Set([...allowed,...answers])].sort();
    const starterIndex=guesses.indexOf(starter),n=answers.length;
    if(starterIndex<0||!n||guesses.some(word=>!/^[A-Z]{5}$/.test(word)))throw Error('Invalid Wordle vocabulary or starter.');

    const guessIndex=new Map(guesses.map((word,index)=>[word,index]));
    const answerGuessIndices=answers.map(word=>guessIndex.get(word));
    const guessLetters=encodeWords(guesses),answerLetters=encodeWords(answers);
    const matrix=new Uint8Array(guesses.length*n);
    const nlogn=Float64Array.from({length:n+1},(_,count)=>count?count*Math.log2(count):0);
    for(let g=0;g<guesses.length;g++){
      const row=g*n;
      for(let a=0;a<n;a++)matrix[row+a]=feedbackCode(guessLetters,g*5,answerLetters,a*5);
      if(g%128===0)onProgress(Math.floor(70*g/guesses.length),'Preparing feedback');
    }

    const histogram=new Uint16Array(patterns),touched=new Uint8Array(patterns);
    const scores=new Float64Array(guesses.length),possible=new Uint8Array(guesses.length);
    function choose(candidates){
      if(candidates.length<=2)return answerGuessIndices[candidates[0]];
      possible.fill(0);
      for(const answer of candidates)possible[answerGuessIndices[answer]]=1;
      let max=-Infinity;
      for(let g=0;g<guesses.length;g++){
        let count=0;
        const row=g*n;
        for(const a of candidates){
          const pattern=matrix[row+a];
          if(histogram[pattern]++===0)touched[count++]=pattern;
        }
        let score=possible[g];
        for(let i=0;i<count;i++){
          const pattern=touched[i];
          score-=nlogn[histogram[pattern]];
          histogram[pattern]=0;
        }
        scores[g]=score;
        if(score>max)max=score;
      }
      const threshold=max-candidates.length*1e-12;
      let first=-1;
      for(let g=0;g<guesses.length;g++){
        if(scores[g]<threshold)continue;
        if(possible[g])return g;
        if(first===-1)first=g;
      }
      return first;
    }
    let solved=0,lastProgress=69;
    function leaf(answer){
      const progress=70+Math.floor(29*++solved/n);
      if(progress!==lastProgress){onProgress(progress,'Building the tree');lastProgress=progress;}
      return answers[answer].toLowerCase();
    }
    function build(candidates,g){
      const groups=new Map(),map={};
      for(const answer of candidates){
        const pattern=matrix[g*n+answer];
        if(!groups.has(pattern))groups.set(pattern,[]);
        groups.get(pattern).push(answer);
      }
      for(const [pattern,group] of groups){
        const key=pattern.toString(3).padStart(5,'0');
        map[key]=pattern===green||group.length===1?leaf(group[0]):build(group,choose(group));
      }
      return {guess:guesses[g].toLowerCase(),map};
    }
    onProgress(70,'Building the tree');
    const tree=build(Array.from(answers.keys()),starterIndex);
    return tree;
  }
  root.EntropyWordle={buildEntropyTree};
  if(typeof module!=='undefined')module.exports=root.EntropyWordle;
})(globalThis);
