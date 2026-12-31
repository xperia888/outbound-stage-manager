"""Seeds a realistic board into the in-memory sheet, opens dashboard.html at TV sizes,
signs in, and checks for page errors and cut-off labels. Screenshots go to out/."""
import asyncio, functools, http.server, threading, json, subprocess, time, urllib.request, random
from playwright.async_api import async_playwright
import os
E2E=os.path.dirname(os.path.abspath(__file__)); REPO=os.path.abspath(os.path.join(E2E, '..', '..'))
now=int(time.time()*1000); H=3600_000; D=24*H
random.seed(7)
# Same shape as the real ONT board: zones W05/W06/N09 first, then S lanes in the order they were added
zone_cols=[{'id':f'col-w05-{n}','name':f'W05.{n}','capacity':4} for n in range(89,113)]+\
          [{'id':f'col-w06-{n}','name':f'W06.{n}','capacity':4} for n in range(61,81)]+\
          [{'id':f'col-n09-{n}','name':f'N09.{n}','capacity':4 if n<12 else 12} for n in range(5,24)]+\
          [{'id':f'col-n08-{n}','name':(f'N08.{n:02d}' if n<5 else f'N8.{n:02d}'),'capacity':6} for n in range(1,9)]
cols=zone_cols+[{'id':f'col-s{n}','name':f'S{n}','capacity':8} for n in list(range(51,63))+list(range(30,51))+list(range(63,81))]
for c in cols:
    if c['name'] in ('S60','S61'): c['smallParcel']=True   # small parcel lanes
cols.append({'id':'col-usps','name':'USPS','capacity':6,'smallParcel':True})   # DHL is not on the board yet
orders=[('SO-40118','FedEx Freight','DOCK-03'),('SO-40122','Old Dominion Freight Line',''),('SO-40131','Estes Express','DOCK-07'),
        ('SO-40140','XPO Logistics','DOCK-01'),('SO-40152','Saia',''),('SO-40160','R+L Carriers','RAMP'),('SO-40163','ABF Freight',''),('SO-40170','FedEx Freight','DOCK-11')]
plan={'S51':[('SO-40140',4,False,2*H)],'S52':[('SO-40140',2,True,2*H),('SO-40163',3,False,5*H)],'S53':[('SO-40118',6,True,30*H)],
      'S54':[('SO-40122',5,False,52*H),('SO-40152',4,False,3*H)],'S55':[('SPK202612050044',3,False,2*H)],'S56':[('SO-40131',7,False,20*H)],'S57':[('SO-40131',3,True,20*H)],
      'S58':[('SO-40160',8,False,9*D)],'S59':[],'S60':[('SO-40170',2,False,40*60_000)],'S61':[('SO-40152',3,True,3*H)],'S62':[],
      'S30':[('SO-40122',2,False,4*H)],'S31':[('SO-40122',8,False,4*H)],'S32':[('SO-40122',9,False,4*H)],'S45':[('SO-40131',1,False,1*H)],
      'S79':[('SO-40160',4,True,2*H)],'S80':[('SO-40160',6,False,2*H)]}
info={o:(c,d) for o,c,d in orders}
zone_plan={'col-usps':[('SO-40195',3,False,2*H)],'col-w05-90':[('SO-40177',4,False,3*H)],'col-w05-91':[('SO-40177',2,False,3*H)],'col-w06-70':[('SO-40181',3,False,26*H)],
           'col-n09-14':[('SO-40185',12,False,5*H)],'col-n09-15':[('SO-40185',5,True,5*H)],'col-n09-6':[('SO-40190',2,False,60*H)],'col-n08-3':[('SO-40199',3,False,4*H)],'col-n09-16':[('SPK202612040007',1,False,30*H)]}
for o,c,d in [('SO-40195','USPS',''),('SO-40177','Saia',''),('SO-40181','Estes Express','DOCK-05'),('SO-40185','Old Dominion',''),('SO-40190','XPO Logistics',''),('SO-40199','Saia',''),('SPK202612050044','UPS Ground',''),('SPK202612040007','USPS','')]: info[o]=(c,d)
pallets=[]; n=884100
for lane,groups in plan.items():
    for o,count,dbl,ageMs in groups:
        for i in range(count):
            n+=1; c,d=info[o]
            pallets.append({'id':f'p{n}','slp':f'SLP-{n}','orderNumber':o,'columnId':f'col-s{lane[1:]}','carrier':c,'destination':'',
                            'dockNumber':d,'notes':'','doubleStacked':dbl,'createdAt':now-ageMs-i*60_000,'history':[]})
for cid,groups in zone_plan.items():
    for o,count,dbl,ageMs in groups:
        for i in range(count):
            n+=1; c,d=info[o]
            pallets.append({'id':f'p{n}','slp':f'{o}-{i+1:02d}','orderNumber':o,'columnId':cid,'carrier':c,'destination':'',
                            'dockNumber':d,'notes':'','doubleStacked':dbl,'createdAt':now-ageMs-i*60_000,'history':[]})
shipped=[{'id':f's{i}','slp':f'SLP-77{i:04d}','orderNumber':'SO-40099','shippedAt':now-i*20*60_000,'stagedAt':now-D} for i in range(14)]
state={'columns':cols,'pallets':pallets,'shippedPallets':shipped,'dwellSettings':{'warningDays':1,'overdueDays':2,'overWeekDays':7},
       'docks':[f'DOCK-{i:02d}' for i in range(1,13)]+['RAMP'],'carriers':[]}
gas=subprocess.Popen(['node',E2E+'/fake-apps-script.mjs',REPO+'/Code.gs','8790'],stdout=subprocess.PIPE); gas.stdout.readline()
req=lambda body: json.loads(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:8790/exec',data=json.dumps(body).encode(),method='POST')).read())
print('seed:',req({'fn':'saveBoardState','args':[json.dumps(state),''],'key':'ont-e2e','warehouse':'ONT'})['ok'])
# Order Intake ship dates for the "Ship today" card (regular orders only)
import datetime
today=datetime.date.today(); yday=today-datetime.timedelta(days=1)
intake=[{'orderNumber':'SO-40160','customer':'A','shipDate':today.isoformat()},                    # on the floor → to ship
        {'orderNumber':'SO-40131','customer':'A','shipDate':today.isoformat()},                    # on the floor → to ship
        {'orderNumber':'SO-40099','customer':'A','shipDate':today.isoformat()},                    # all shipped → done
        {'orderNumber':'SO-40200','customer':'A','shipDate':today.strftime('%m/%d/%Y')},           # not staged yet → to ship
        {'orderNumber':'SO-40201','customer':'A','shipDate':today.isoformat(),'status':'Cancelled'},  # cancelled → not counted
        {'orderNumber':'SO-40122','customer':'A','shipDate':yday.isoformat()},                     # yesterday, still on floor → late
        {'orderNumber':'SO-40118','customer':'A','shipDate':(today+datetime.timedelta(days=2)).isoformat()},
        # small parcel, due today: not counted
        {'orderNumber':'SPK202611270050','customer':'A','shipDate':today.isoformat()},
        {'orderNumber':'P20261127001','customer':'A','shipDate':today.isoformat()},
        {'orderNumber':'DN-DROP-1','customer':'A','orderType':'dropship','shipDate':today.isoformat()},
        {'orderNumber':'DN-UPS-1','customer':'A','carrier':'UPS_GROUND','shipDate':today.isoformat()},
        {'orderNumber':'DN-FXF-1','customer':'A','carrier':'FedEx Freight','shipDate':today.isoformat()},
        {'orderNumber':'SO-40195','customer':'A','carrier':'USPS','shipDate':yday.isoformat()}]   # small parcel, late: not counted / not red   # freight = regular (not staged)
print('intake:',req({'fn':'upsertOrders','args':[intake,{'enteredBy':'E2E'}],'key':'ont-e2e','warehouse':'ONT'}).get('ok'))
site=http.server.ThreadingHTTPServer(('127.0.0.1',8769),functools.partial(http.server.SimpleHTTPRequestHandler,directory=REPO))
site.RequestHandlerClass.log_message=lambda *a: None
threading.Thread(target=site.serve_forever,daemon=True).start()
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
        for (w,h) in [(1920,1080),(1366,768),(390,844)]:
            ctx=await b.new_context(viewport={'width':w,'height':h})
            async def to_gas(route):
                data=route.request.post_data or ''
                resp=await asyncio.to_thread(lambda: urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:8790/exec',data=data.encode(),method='POST')).read())
                await route.fulfill(body=resp,content_type='application/json',headers={'Access-Control-Allow-Origin':'*'})
            await ctx.route('https://script.google.com/**',to_gas)
            pg=await ctx.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
            await pg.goto('http://127.0.0.1:8769/dashboard.html'); await pg.wait_for_timeout(800)
            signin=await pg.is_visible('#signin')
            await pg.fill('#signin-code','ont-e2e'); await pg.click('#signin-btn'); await pg.wait_for_timeout(2500)
            over=await pg.evaluate("""() => [...document.querySelectorAll('.door .ord, .door .name, .order-span, .order-row .ono, .lane-head .lname, .lane-head .count, .kpi .value')].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim()).slice(0,10)""")
            if w < 900:
                ph=await pg.evaluate("() => ({phone: document.body.classList.contains('phone'), pageOverflow: document.documentElement.scrollWidth - innerWidth, laneW: Math.round(document.querySelector('#lanes-row .lane').getBoundingClientRect().width), sScrolls: document.querySelector('.sec-s .lane-scroll').scrollWidth > document.querySelector('.sec-s .lane-scroll').clientWidth, kpiFont: getComputedStyle(document.querySelector('.kpi .value')).fontSize})")
                print('    phone layout:', ph)
            print(f'{w}x{h}: signin shown={signin} errors={errs[:2]} truncated={over} sync=', await pg.text_content('#sync-text'))
            info=await pg.evaluate("() => ({docks:[...document.querySelectorAll('.door .name')].map(e=>e.textContent), lanes:document.querySelectorAll('.lane').length, first:document.querySelector('.lane .lname').textContent, laneW:Math.round(document.querySelector('.lane').getBoundingClientRect().width), spans:[...document.querySelectorAll('.order-span:not(.blank)')].map(e=>e.textContent), foot:document.getElementById('floor-foot-right').textContent})")
            print('   ',info)
            chk=await pg.evaluate("""() => {
                const zones=[...document.querySelectorAll('#zones-row .zone .zname')].map(e=>e.textContent);
                const first=document.querySelector('#s-side .zone');
                const sR=document.querySelector('.sec-s').getBoundingClientRect(), pR=first.getBoundingClientRect();
                const parcelRightOfS = Math.abs(pR.top - sR.top) < 4 && pR.left > sR.right;
                const n08=document.querySelector('#zones-row .zone').getBoundingClientRect(), n09=[...document.querySelectorAll('#zones-row .zone')][1].getBoundingClientRect();
                const n08LeftOfN09 = n08.right <= n09.left && Math.abs(n08.top - n09.top) < 4;
                const firstLanes=[...first.querySelectorAll('.lane .lname')].map(e=>e.textContent);
                const pcl=[...document.querySelectorAll('.lane.parcel .lname')].map(e=>e.textContent);
                const staged=getComputedStyle(document.querySelector('.tile:not(.docked):not(.late-order):not([class*=lvl-w]):not([class*=lvl-o])')).backgroundColor;
                // every tile in a 2x spot has the same height
                const halves=[...document.querySelectorAll('#lanes-row .spot.filled')].filter(s=>s.querySelectorAll('.tile').length===2).map(s=>[...s.querySelectorAll('.tile')].map(t=>Math.round(t.getBoundingClientRect().height)));
                const lone=document.querySelectorAll('.tile.open-half').length;
                const sRow=[...document.querySelectorAll('#lanes-row .lane .lname')].map(e=>e.textContent);
                const fl=document.querySelector('.floor').getBoundingClientRect(), st=document.getElementById('stage').getBoundingClientRect();
                const docksTitle=document.querySelector('.floor-title .sec-tag').textContent;
                const docksBg=getComputedStyle(document.querySelector('.sec-docks')).backgroundColor, sBg=getComputedStyle(document.querySelector('#lanes-row').closest('.section')).backgroundColor;
                const ship=document.getElementById('kpi-ship');
                const stack=document.querySelector('.zone-stack');
                const stackNames=stack ? [...stack.querySelectorAll('.zname')].map(e=>e.textContent) : [];
                const zr=[...document.querySelectorAll('#zones-row > *')].map(e=>Math.round(e.getBoundingClientRect().width));
                return {docksTitle, docksDistinct: docksBg !== sBg, ship: ship ? ship.querySelector('.label').textContent + ' | ' + ship.querySelector('.value').textContent + ' | ' + ship.querySelector('.note').textContent : null,
                    lateTiles: document.querySelectorAll('.tile.late-order').length,
                    lateTileOrders: [...new Set([...document.querySelectorAll('.tile.late-order')].map(t => t.title.split(' · ')[1]))],
                    lateSpan: [...document.querySelectorAll('.order-span.late')].map(e => e.title),
                    shipStandsOut: ship ? ship.classList.contains('todo') && getComputedStyle(ship).backgroundColor !== getComputedStyle(document.querySelector('.kpi:not(#kpi-ship)')).backgroundColor : false, stackNames, zoneWidths: zr,
                    zones, firstLanes, parcelRightOfS, n08LeftOfN09,
                    n08Lanes: document.querySelector('#zones-row .zone').querySelectorAll('.lane').length,
                    footHasN8: /N0?8\./.test(document.getElementById('floor-foot-right').textContent),
                    parcelVsS: +(first.querySelector('.lane').getBoundingClientRect().width / document.querySelector('#lanes-row .lane').getBoundingClientRect().width).toFixed(2), sHasParcel: sRow.includes('S60') || sRow.includes('S61'), aside: !!document.querySelector('aside'),
                    kpis:[...document.querySelectorAll('.kpi .label')].map(e=>e.textContent), ver: document.getElementById('app-ver').textContent,
                    floorToBottom: Math.round((st.bottom - fl.bottom) / (st.height / 1080)), dhlDim: first.querySelectorAll('.lane')[1]?.style.opacity, pcl, staged, halvesSame: halves.every(h=>Math.abs(h[0]-h[1])<=1), twoXHeights:[...new Set(halves.flat())], lone,
                    bad: [...document.querySelectorAll('#lanes-row .spot.filled')].filter(s=>s.querySelectorAll('.tile').length===2).map(s=>[s.closest('.lane').querySelector('.lname').textContent, ...[...s.querySelectorAll('.tile')].map(t=>t.className+':'+t.getBoundingClientRect().height.toFixed(1))]).filter(x=>Math.abs(parseFloat(x[1].split(':')[1])-parseFloat(x[2].split(':')[1]))>1).slice(0,4)};
            }""")
            ok = (chk['docksTitle']=='Loading docks' and chk['docksDistinct'] and chk['zones'][:4]==['N08','N09','W05','W06'] and (chk['parcelRightOfS'] or w < 900) and (chk['n08LeftOfN09'] or w < 900)
                  and chk['n08Lanes']==8 and not chk['footHasN8'] and (w < 900 or chk['parcelVsS'] <= 1.45) and chk['stackNames']==['W05','W06']
                  and chk['ship']=='Ship today | 4+1 late | of 5 due · 29 plts on floor · 24 late plts' and chk['shipStandsOut']
                  and chk['lateTiles']==24 and chk['lateTileOrders']==['SO-40122'] and 'SO-40122' in chk['lateSpan'] and chk['firstLanes']==['USPS','DHL','S60','S61'] and chk['dhlDim']=='0.45'
                  and not chk['sHasParcel'] and not chk['aside'] and chk['ver'].startswith('v1.')
                  and any('Dwell' in k for k in chk['kpis']) and 'Staged today' in chk['kpis'] and (w < 900 or chk['floorToBottom'] <= 20)
                  and {'S60','S61','USPS'} <= set(chk['pcl']) and chk['staged'] in ('rgb(29, 78, 216)',) and chk['halvesSame'] and chk['lone']>=1)
            print(f"    {'PASS' if ok else 'FAIL'} Parcel block (USPS, DHL, S60, S61) on the right of the S lanes (lanes as narrow as S lanes), N08 (incl. not-yet-renamed N8.xx) left of N09, no bottom cards, dwell + staged today on top, version, floor fills the screen, blue staged, equal 2x halves:", chk)
            pc=await pg.evaluate("""() => ({
                tiles: [...document.querySelectorAll('.tile.pcl')].map(t => t.dataset.carrier + ':' + t.textContent + (t.classList.contains('pcl-old') ? ':old' : '')).sort(),
                ovf: [...document.querySelectorAll('.lane.ovf')].map(l => l.querySelector('.lname').textContent + '|' + (l.querySelector('.ovf-tag') || {}).textContent),
                card: (document.getElementById('kpi-pcl') || {}).textContent?.replace(/\\s+/g, ' ').trim(), cardClass: (document.getElementById('kpi-pcl') || {}).className,
                alert: document.getElementById('pcl-alert').classList.contains('hidden') ? null : document.getElementById('pcl-alert').textContent,
                legendHidden: document.getElementById('legend').classList.contains('hidden'),
                block: document.querySelector('#s-side .zinfo').textContent, blockRed: document.querySelector('#s-side .zone').classList.contains('pcl-full'),
                laneTags: [...document.querySelectorAll('#s-side .lane-head .pcl')].map(e => e.textContent),
                carriers: [...document.querySelectorAll('#kpi-pcl .note .c')].map(e => e.textContent),
                kpiOverlap: (() => { const k = document.getElementById('kpis').getBoundingClientRect(), b = document.querySelector('.brand').getBoundingClientRect(), c = document.querySelector('.clock').getBoundingClientRect();
                    const first = document.querySelector('#kpis .kpi').getBoundingClientRect(), last = [...document.querySelectorAll('#kpis .kpi')].pop().getBoundingClientRect();
                    return first.left < b.right - 1 || last.right > c.left + 1; })(),
                upsBg: getComputedStyle(document.querySelector('.tile.pcl-ups')).backgroundColor, uspsBg: getComputedStyle(document.querySelector('.tile.pcl-usps')).backgroundColor })""")
            pok=(pc['tiles'].count('UPS:U')==3 and 'USPS:P:old' in pc['tiles'] and pc['tiles'].count('USPS:P')==3 and len(pc['tiles'])==7
                 and sorted(pc['ovf'])==['16|PCL 1','S55|PCL 3'] and pc['cardClass']=='kpi ovf'
                 and pc['card'].startswith('Parcel to load 7') and '4 overflow' in pc['card'] and '1 old' in pc['card'] and pc['carriers']==['U3','P4'] and 'Other' not in pc['card'] and ' at ' not in pc['card']
                 and pc['tiles'].count('Parcel:•')==0 and (w < 900 or not pc['kpiOverlap'])
                 and pc['alert'] and 'S55 ×3' in pc['alert'] and 'N09.16 ×1' in pc['alert'] and 'full' not in pc['alert'] and pc['legendHidden']
                 and '+4 overflow' in pc['block'] and pc['blockRed'] and pc['laneTags'][:1]==['USPS'] and pc['upsBg']!=pc['uspsBg'])
            if w == 1920:
                nocard=await pg.evaluate("""() => { const keep = board.pallets; board.pallets = keep.filter(p => p.columnId !== 'col-s55' && p.columnId !== 'col-n09-16'); render();
                    const r = [!!document.getElementById('kpi-pcl'), document.getElementById('pcl-alert').classList.contains('hidden'), !document.getElementById('legend').classList.contains('hidden'),
                               !document.querySelector('.lane.ovf')]; board.pallets = keep; render(); return r; }""")
                print(f"    {'PASS' if nocard==[False,True,True,True] else 'FAIL'} no overflow: no Parcel to load card, no notice (legend back), no outlined lanes:", nocard)
            print(f"    {'PASS' if pok else 'FAIL'} small parcel: carrier color + letter, overflow lanes outlined with PCL n, Parcel to load card (overflow, since yesterday, by carrier), notice in place of the legend, Parcel block +overflow:", pc)
            await pg.screenshot(path=f'{E2E}/out/dashboard_{w}x{h}.png', full_page=(w < 900))
            # Theme button switches to dark and back
            await pg.click('#theme-btn'); await pg.wait_for_timeout(300)
            dark=await pg.evaluate("document.body.classList.contains('dark')")
            await pg.screenshot(path=f'{E2E}/out/dashboard_{w}x{h}_dark.png')
            await pg.keyboard.press('t'); await pg.wait_for_timeout(200)
            light=not await pg.evaluate("document.body.classList.contains('dark')")
            print(f'    theme switch: dark={dark} back_to_light={light}')
            if w == 1920:
                # "Small parcel orders" ticked on the staging page (shared in the board) → late small parcel counted too
                st2=dict(state); st2['shipTodaySettings']={'parcelLate': True}
                req({'fn':'saveBoardState','args':[json.dumps(st2)],'key':'ont-e2e','warehouse':'ONT'})   # no base: overwrite
                await pg.reload(); await pg.wait_for_timeout(3500)
                on=await pg.evaluate("[document.querySelector('#kpi-ship .label').textContent, document.querySelector('#kpi-ship .late-chip')?.textContent, document.querySelector('#kpi-ship .late-chip')?.title]")
                ok2 = on[0]=='Ship today+PCL' and on[1]=='+2 late' and 'SO-40195' in on[2] and 'incl. 1 small parcel' in on[2]
                print(f"    {'PASS' if ok2 else 'FAIL'} parcel reminder ticked: late small parcel counted on the card:", on)
                req({'fn':'saveBoardState','args':[json.dumps(state)],'key':'ont-e2e','warehouse':'ONT'})
                await pg.reload(); await pg.wait_for_timeout(3500)
                # 3D: a newly staged pallet drops in (only that one), the changed card flips; the 3D switch works
                st3=json.loads(json.dumps(state)); newp=dict(st3['pallets'][0]); newp['id']='p-new-3d'; newp['dockNumber']=''
                st3['pallets'].append(newp)
                req({'fn':'saveBoardState','args':[json.dumps(st3)],'key':'ont-e2e','warehouse':'ONT'})
                await pg.evaluate('refresh()'); await pg.wait_for_timeout(300)
                fx=await pg.evaluate("({enter:[...document.querySelectorAll('.tile.enter')].map(t=>t.dataset.pid), bump:[...document.querySelectorAll('.kpi.bump .label')].map(e=>e.textContent), fx: document.body.classList.contains('fx3d')})")
                await pg.evaluate('refresh()'); await pg.wait_for_timeout(300)
                again3=await pg.evaluate("document.querySelectorAll('.tile.enter').length")
                ok4 = fx['fx'] and fx['enter']==['p-new-3d'] and 'Pallets staged' in fx['bump'] and again3==0
                print(f"    {'PASS' if ok4 else 'FAIL'} 3D: only the new pallet drops in, its card flips, nothing replays on the next refresh:", fx, again3)
                await pg.click('#fx-btn'); await pg.wait_for_timeout(200)
                off=await pg.evaluate("[document.body.classList.contains('fx3d'), document.getElementById('fx-btn').textContent]")
                await pg.reload(); await pg.wait_for_timeout(2500)
                off2=await pg.evaluate("document.body.classList.contains('fx3d')")
                await pg.click('#fx-btn'); await pg.wait_for_timeout(200)
                on2=await pg.evaluate("document.body.classList.contains('fx3d')")
                print(f"    {'PASS' if (off==[False,'3D off'] and off2 is False and on2) else 'FAIL'} 3D switch turns it off, remembers it, and back on:", off, off2, on2)
                await pg.evaluate("toggleTheme()"); await pg.wait_for_timeout(3000)
                await pg.screenshot(path=f'{E2E}/out/dashboard_3d_dark.png')
                await pg.evaluate("toggleTheme()")
                req({'fn':'saveBoardState','args':[json.dumps(state)],'key':'ont-e2e','warehouse':'ONT'})
                await pg.evaluate('refresh()'); await pg.wait_for_timeout(800)
                # Click a loading dock → confirm → ship everything loaded there
                d7key = await pg.evaluate("[...document.querySelectorAll('.door.active')].find(d => d.querySelector('.name').textContent === 'D7').dataset.dock")
                d7 = sum(1 for x in state['pallets'] if str(x.get('dockNumber','')).strip().upper() == d7key)
                await pg.locator('.door.active', has=pg.locator('.name', has_text='D7')).first.click(force=True, timeout=5000); await pg.wait_for_timeout(400)
                box = await pg.evaluate("({open: !document.getElementById('ship-dock').classList.contains('hidden'), title: document.getElementById('ship-dock-title').textContent, go: document.getElementById('ship-dock-go').textContent, rows: document.querySelectorAll('#ship-dock-list .sd-row').length})")
                await pg.screenshot(path=f'{E2E}/out/dashboard_ship_dock.png')
                await pg.click('#ship-dock-cancel'); await pg.wait_for_timeout(300)
                still = sum(1 for x in json.loads(req({'fn':'loadBoardState','key':'ont-e2e','warehouse':'ONT'})['stateJson'])['pallets'] if str(x.get('dockNumber','')).strip().upper() == d7key)
                okc = box['open'] and box['title'] == 'Ship everything at D7?' and box['go'] == f'Ship {d7} pallets' and still == d7 and not await pg.is_visible('#ship-dock')
                print(f"    {'PASS' if okc else 'FAIL'} clicking a loading dock asks first; Cancel ships nothing:", box, still)
                await pg.locator('.door.active', has=pg.locator('.name', has_text='D7')).first.click(force=True, timeout=5000); await pg.wait_for_timeout(300)
                await pg.fill('#ship-dock-by', 'E2E Lead'); await pg.click('#ship-dock-go'); await pg.wait_for_timeout(3500)
                after = json.loads(req({'fn':'loadBoardState','key':'ont-e2e','warehouse':'ONT'})['stateJson'])
                left = sum(1 for x in after['pallets'] if str(x.get('dockNumber','')).strip().upper() == d7key)
                shipped_d7 = sum(1 for x in after.get('shippedPallets', []) if str(x.get('dockNumber','')).strip().upper() == d7key)
                d7_open = await pg.evaluate("[...document.querySelectorAll('#docks-row .door')].find(d => d.querySelector('.name').textContent === 'D7')?.classList.contains('active') === false")
                oks = left == 0 and shipped_d7 >= d7 and d7_open and len(after['pallets']) == len(state['pallets']) - d7
                print(f"    {'PASS' if oks else 'FAIL'} Ship → D7's pallets are shipped (and only those), D7 shows Open:", left, shipped_d7, d7_open)
                req({'fn':'saveBoardState','args':[json.dumps(state)],'key':'ont-e2e','warehouse':'ONT'})
                await pg.evaluate('refresh()'); await pg.wait_for_timeout(800)
                # A search on the staging page → the matching lanes flash here for ~12 s
                req({'fn':'flashLanes','args':[{'kind':'order','label':'SO-40122','lanes':['S30','S31','S32','S54']}],'key':'ont-e2e','warehouse':'ONT'})
                await pg.evaluate('refresh()'); await pg.wait_for_timeout(1500)
                fl=await pg.evaluate("({lanes:[...document.querySelectorAll('.lane.flash .lname')].map(e=>e.textContent), banner: document.getElementById('flash-banner').classList.contains('on') ? document.getElementById('flash-banner').textContent : ''})")
                await pg.screenshot(path=f'{E2E}/out/dashboard_flash.png')
                ok3 = fl['lanes']==['S30','S31','S32','S54'] and 'Order SO-40122 · 4 lanes' in fl['banner']
                print(f"    {'PASS' if ok3 else 'FAIL'} search on the staging page flashes the matching lanes + banner:", fl)
                await pg.evaluate('refresh()'); await pg.wait_for_timeout(500)
                again=await pg.evaluate("document.querySelectorAll('.lane.flash').length")
                await pg.wait_for_timeout(12500)
                gone=await pg.evaluate("document.querySelectorAll('.lane.flash').length === 0 && !document.getElementById('flash-banner').classList.contains('on')")
                print(f"    {'PASS' if (again==4 and gone) else 'FAIL'} the same flash isn't restarted by the next refresh and stops after ~12 s:", again, gone)
            await ctx.close()
        # Parcel lanes: the carrier's name under the lane number, in its color; two carriers get a line each
        cur=req({'fn':'loadBoardState','args':[],'key':'ont-e2e','warehouse':'ONT'}); st=json.loads(cur['stateJson'])
        st['pallets']=[x for x in st['pallets'] if x['columnId'] not in ('col-s60','col-s61','col-usps')]
        for k,(cid,car) in enumerate([('col-s60','UPS Ground'),('col-s61','FedEx'),('col-s61','DHL'),('col-s60','UPS')]):
            st['pallets'].append({'id':f'pc{k}','slp':f'PC-{k}','orderNumber':f'PCL-T-{k}','columnId':cid,'carrier':car,'createdAt':now,'dockNumber':'','history':[]})
        print('carrier seed:',req({'fn':'saveBoardState','args':[json.dumps(st),cur['updatedAt']],'key':'ont-e2e','warehouse':'ONT'})['ok'])
        for (w,h) in [(1920,1080),(1366,768),(390,844)]:
            ctx=await b.new_context(viewport={'width':w,'height':h}); await ctx.route('https://script.google.com/**',to_gas)
            pg=await ctx.new_page(); await pg.goto('http://127.0.0.1:8769/dashboard.html'); await pg.wait_for_timeout(600)
            await pg.fill('#signin-code','ont-e2e'); await pg.click('#signin-btn'); await pg.wait_for_timeout(2500)
            got=await pg.evaluate("""() => Object.fromEntries([...document.querySelectorAll('#s-side .lane.parcel')].map(l => [l.querySelector('.lname').textContent, [...l.querySelectorAll('.lane-head .pcl')].map(e => {
                const g=document.createRange(); g.selectNodeContents(e); const t=g.getBoundingClientRect(), L=l.getBoundingClientRect(), S=l.querySelector('.spots').getBoundingClientRect(), Z=l.closest('.zone').getBoundingClientRect();
                const fits=t.left>=L.left && t.right<=L.right && t.bottom<=S.top+1 && t.top>=l.querySelector('.lname').getBoundingClientRect().bottom-2 && (innerWidth<900 || L.right<=Z.right);
                return [e.textContent, getComputedStyle(e).backgroundColor, fits]; })]))""")
            good=[x[0] for x in got.get('S60',[])]==['UPS'] and sorted(x[0] for x in got.get('S61',[]))==['DHL','FedEx'] and [x[0] for x in got.get('USPS',[])]==['—'] \
                and len({x[1] for l in ('S60','S61') for x in got[l]})==3 and all(x[2] for l in got.values() for x in l)
            print(f"{w}x{h}: {'PASS' if good else 'FAIL'} carrier names under the parcel lane numbers, one color each, not cut off", got)
            await pg.screenshot(path=E2E+f'/out/dashboard_carriers_{w}.png')
            if w==1920: await pg.locator('#s-side').screenshot(path=E2E+'/out/dashboard_carriers_block.png')
            await ctx.close()
        await b.close()
os.makedirs(os.path.join(E2E, 'out'), exist_ok=True)
asyncio.run(main()); gas.terminate(); site.shutdown()
