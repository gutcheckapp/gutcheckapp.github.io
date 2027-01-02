/* Anonymous usage counts with GoatCounter (no cookies, nothing personal, no keys).
   CODE = the GoatCounter site code (the "xxx" in xxx.goatcounter.com). Empty = counting off.
   Counts: screens opened (as pages like /home, /picks), plus events: launch as a home-screen app
   or in the browser, installs to the home screen, and shares. Anyone can turn it off in Settings
   (Your data → "Count my visits"); that sets localStorage gc.nocount=1. */
(function(){
 var CODE='gutcheck';
 var on=function(){try{return !!CODE&&localStorage.getItem('gc.nocount')!=='1'&&/(^|\.)github\.io$/.test(location.hostname)&&!navigator.webdriver}catch(e){return false}};
 var standalone=function(){try{return matchMedia('(display-mode: standalone)').matches||navigator.standalone===true}catch(e){return false}};
 var ref=document.referrer&&document.referrer.indexOf(location.origin)!==0?document.referrer:'';
 var send=function(p,t,ev){if(!on())return;
  var q='p='+encodeURIComponent(p)+'&t='+encodeURIComponent(t||p)+'&s='+encodeURIComponent(screen.width+','+screen.height+','+(devicePixelRatio||1))+'&rnd='+Math.random().toString(36).slice(2);
  if(ev)q+='&e=true';else if(ref){q+='&r='+encodeURIComponent(ref);ref=''}
  var u='https://'+CODE+'.goatcounter.com/count?'+q;
  var i=new Image();i.src=u};
 var last=null;
 window.GCS={
  code:function(){return CODE},
  on:on,
  // one count per screen change (moving game to game inside Picks is one screen)
  screen:function(p,t){if(p===last)return;last=p;send(p,t)},
  ev:function(name){send(name,name,true)},
  setOn:function(v){try{v?localStorage.removeItem('gc.nocount'):localStorage.setItem('gc.nocount','1')}catch(e){}}
 };
 // once per launch: how the app was opened
 var launched=false;
 window.addEventListener('load',function(){if(launched)return;launched=true;GCS.ev(standalone()?'open-home-screen-app':'open-in-browser')});
 window.addEventListener('appinstalled',function(){GCS.ev('installed-to-home-screen')});
})();
