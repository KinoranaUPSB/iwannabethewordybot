'use strict';
importScripts('entropy-wordle.js?v=1');

self.onmessage=({data:{starter,allowed,answers}})=>{
  try{
    const tree=EntropyWordle.buildEntropyTree(starter,allowed,answers,(value,stage)=>{
      self.postMessage({value,stage});
    });
    self.postMessage({tree});
  }catch(error){
    self.postMessage({error:error.message});
  }
};
