import {readFileSync} from "node:fs";
import {setTimeout as wait} from "node:timers/promises";
const version = s=>/fpl-pro-shell-[a-f0-9]+/.exec(s)?.[0];
const local=version(readFileSync("static/sw.js","utf8"));
const origin=process.env.BASE_URL || "https://fplnba.web.app";
if(!local)throw new Error("No local shell version");
let verified=false;
const maxAttempts = process.env.FPL_VERIFY_ONCE === "1" ? 1 : 5;
for(let attempt=1;attempt<=maxAttempts;attempt++){
  try {
    const [sw,home]=await Promise.all(["sw.js",""].map(async file=>{
      const response=await fetch(`${origin}/${file}?verify=${local}`,{signal:AbortSignal.timeout(15000),cache:"no-store"});
      if(!response.ok) throw new Error("HTTP "+response.status);
      return response.text();
    }));
    if(version(sw)===local && home.includes('id="planSyncStatus"') && home.includes('id="dataAgeNotice"')){
      console.log("Hosting verified",local);
      verified=true;
      break;
    }
  }catch(err){console.warn(err.message)}
  if(attempt<maxAttempts) await wait(3000);
}
if (!verified) throw new Error("Hosting does not yet match "+local);
