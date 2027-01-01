// Standalone test origin. Synthetic players and managers, never forwards requests.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, extname, sep } from "node:path";
import { chromium } from "playwright";

const gw_ctx = { current_gw: 12, next_gw: 13, max_ft: 5, deadline_thai: "10/01 18:00", hours_until_deadline: 24 };
const players = [1,2,2,2,2,3,3,3,3,4,4,1,2,3,4,4].map((pos,i) => ({
  id:i+1, pos, pos_name:["","GK","DEF","MID","FWD"][pos], web_name:`Player ${i+1}`, full_name:`Player ${i+1}`,
  team_id:1+i%6, team_short:`T${1+i%6}`, now_cost:50, selling_cost:50, is_captain:i===9, is_vice_captain:i===10,
  xpts:4, xmins:80, next_gw_xmins:80, next_gw_xpts:4, horizon_xpts:24, minutes:90, pts:3, mult:1, status:"a",
  gw_xpts:{13:4,14:5}, upcoming_fixtures:[{gw:13,label:"T9 (H)"},{gw:14,label:"T7 (A)"}], rolling:{},
}));
const lineup={starters:players.slice(0,11),bench:players.slice(11,15),formation:"4-4-2",starting_xpts_with_captain:48,gw:13};
const plan={num_transfers:1, swaps:[{out:players[10],in:players[15]}],ft_used:1,hit_cost:0,bank_after:12,
  net_horizon_gain:3, gross_horizon_gain:3, next_gw_gain:2, remaining_ft_next_gw:1,gw_breakdown:[]};
function fixture(url, server) {
  const [, ,kind,id]=url.pathname.split("/");
  switch(kind) {
    case "overview": return {gw_ctx,players_index:players,top_spotlight:[]};
    case "team": return {gw_ctx,manager:{team_id:Number(id),team_name:`Demo <${id}> & FC`,bank:12,available_ft:1,total_sellable_value:762,
      overall_rank:10,overall_points:120,classic_leagues:[],available_chips:[]},lineup, squad:players.slice(0,15),captain_candidates:[]};
    case "live": return {gw:12,team_id:Number(id),captured_at_ms:Date.now(),matches_live:1,players:players.slice(0,15),total_live_pts:33,fixtures:[]};
    case "transfers": return {gw_ctx,gws:[13,14,15,16,17,18],horizon:6,available_ft:1,bank:12,best_free_plan:plan,top_alternatives:[],roll_ft_plan:{remaining_ft_next_gw:2}};
    case "simulate-transfers": return {valid:true,plan,new_lineup:{...lineup,starters:[...players.slice(0,10),players[15]]}};
    case "players": return {gw_ctx,players:players.filter(p=>p.web_name.toLowerCase().includes(url.searchParams.get("q")||""))};
    case "creator": return {gw:13,manager:{id:Number(id),team_id:Number(id),team_name:"Demo Creator FC",player_name:"Creator Tester",overall_rank:1234,overall_points:4567},lineup,fetched_at_thai:"01/01/2027 14:00",active_chip:null};
    case "compare": {
      const ids=[+url.searchParams.get("id1"),+url.searchParams.get("id2")];
      const pick=(id)=> {
        const p=players.find(x=>x.id===id)||players[0];
        return {...p, rolling:{rolling_xgi90:0.5,rolling_xg90:0.3,rolling_xa90:0.2,rolling_defcon90:7}, gw_history:[{gw:12,minutes:90,xg:0.3,xa:0.2,xgi:0.5,goals:0,assists:1,points:5,defcon:3}]};
      };
      return {player1:pick(ids[0]),player2:pick(ids[1]),horizon:6,verdict:"เปรียบเทียบนักเตะทดสอบ",gws:[13,14],winner_id:ids[0]};
    }
    case "fixtures": return {gw_ctx,teams:[],gws:[13,14],matrix:[]};
    case "injuries": return {players:[],injuries:[],items:[]};
    case "standings": return {table:[],teams:[],rows:[]};
    default: return {available:false,items:[],players:[],teams:[],rows:[],gws:[],fixtures:[],paths:[],results:[],history:[],valid:false};
  }
}
export async function launch() {
  const channel = process.env.PW_CHANNEL || (!existsSync(chromium.executablePath()) && process.platform === "win32" ? "chrome" : undefined);
  return chromium.launch({headless:true,channel});
}
export async function localSite(root=resolve("static")) {
  root=resolve(root);
  const metrics = {failNextTeam:false,requests:[],bytes:0};
  const server=createServer(async(req,res)=>{
    try {
      const url=new URL(req.url,"http://localhost");
      const path=url.pathname;
      const send=(status,body,type,cache="no-store")=>{
        metrics.requests.push(path);
        metrics.bytes+=Buffer.byteLength(body);
        res.writeHead(status,{"Content-Type":type,"Cache-Control":cache});
        res.end(body);
      };
      if(path.startsWith("/api/")){
        const fail=path.startsWith("/api/team/") && metrics.failNextTeam;
        if(fail) metrics.failNextTeam=false;
        const wait=url.searchParams.get("q")==="player 1"?500:5;
        await new Promise(r=>setTimeout(r,wait));
        return send(fail?503:200,JSON.stringify(fail?{error:"busy"}:fixture(url,metrics)),"application/json");
      }
      const file=resolve(root,"."+(path==="/"?"/index.html":path));
      if(!file.startsWith(root+sep))throw new Error();
      const type={".html":"text/html",".css":"text/css",".js":"text/javascript",".png":"image/png",".svg":"image/svg+xml",".json":"application/json",".webp":"image/webp"}[extname(file)];
      send(200,await readFile(file),type||"application/octet-stream",url.search ? "max-age=3600" : "no-cache");
    } catch {res.writeHead(404);res.end();}
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  return {origin:`http://127.0.0.1:${server.address().port}`,metrics,close:()=>server.close()};
}
export async function isolatedPage(context) {
  const page=await context.newPage();
  const cdp=await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setBlockedURLs",{urls:["https://*","*firebase-sync.js*"]});
  page.setDefaultTimeout(5000);
  return {page,cdp};
}

lineup.bench_xpts=16;

// Fill derived projection fields for the stats and transfer panels.
for (const p of players) Object.assign(p.rolling,{eff_xgi90:0.45,eff_defcon90:7});
const rawFixture = fixture;
fixture = (url, server) => {
  const data=rawFixture(url,server);
  if(url.pathname.startsWith("/api/transfers/")) Object.assign(data,{
    baseline:{next_gw_xpts:48,horizon_xpts:240}, squad:players.slice(0,15), candidates:[players[15]]
  });
  if(url.pathname.startsWith("/api/team/")) Object.assign(data,{playable_starters:11,readiness_score:9});
  return data;
};

const projectionFixture=fixture;
fixture=(url,server)=>{
  const data=projectionFixture(url,server);
  if(data.best_free_plan) {
    data.squad_table=data.squad;
    data.candidate_pool={4:data.candidates};
  }
  return data;
};
