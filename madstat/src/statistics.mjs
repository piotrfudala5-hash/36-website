// Pure calculations shared by the dashboard and its regression tests.
// A missing measurement is null; it must never become a fabricated zero.
const dayMs = 86400000;
export const finite = value => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value)) ? Number(value) : null;
export function timestamp(value) {
  if (value?.toMillis) return value.toMillis();
  if (value?.toDate) return value.toDate().getTime();
  if (value && typeof value === 'object' && finite(value.seconds ?? value._seconds) !== null) return Number(value.seconds ?? value._seconds) * 1000;
  if (typeof value === 'number') return value < 1e11 ? value * 1000 : value;
  const result = Date.parse(value);
  return Number.isFinite(result) ? result : null;
}
export function day(value, zone = 'Europe/Warsaw') {
  const time = timestamp(value);
  if (time === null) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone: zone, year:'numeric', month:'2-digit', day:'2-digit'}).formatToParts(new Date(time));
  const p = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export const identity = row => row.ownerUid || row.userId || row.user_id || row.userPseudoId || row.user_pseudo_id || row.playerId || '';
export const rowTime = row => timestamp(row.createdAtIso ?? row.eventTimestamp ?? row.createdAt ?? row.timestamp ?? row.lastSeenRaw ?? row.lastSeen);
export function uniqueUsers(sessions, days = 1, now = Date.now()) {
  const today = Date.parse(day(now));
  const valid = sessions.filter(row => identity(row) && rowTime(row) !== null);
  if (!valid.length) return null;
  return new Set(valid.filter(row => {
    const date = Date.parse(day(rowTime(row)));
    return date <= today && date > today - days * dayMs;
  }).map(identity)).size;
}
export function averageDuration(rows) {
  const measured = rows.map(row => finite(row.durationSeconds ?? row.duration_seconds)).filter(value => value !== null && value >= 0);
  return measured.length ? measured.reduce((a,b) => a+b, 0) / measured.length / 60 : null;
}
export function sessionsPerUser(rows) {
  const valid = rows.filter(row => identity(row) && rowTime(row) !== null);
  return valid.length ? valid.length / new Set(valid.map(identity)).size : null;
}
export function retention(rows, offset, now = Date.now()) {
  const today = Date.parse(day(now));
  const users = new Map();
  for (const row of rows) {
    if (!identity(row) || rowTime(row) === null) continue;
    const date = Date.parse(day(rowTime(row)));
    if (date > today) continue;
    const dates = users.get(identity(row)) || new Set(); dates.add(date); users.set(identity(row), dates);
  }
  let eligible = 0, returned = 0;
  for (const dates of users.values()) {
    const first = Math.min(...dates), target = first + offset * dayMs;
    // Today's incomplete cohort is excluded; each Dn has its own denominator.
    if (target >= today) continue;
    eligible++;
    if (dates.has(target)) returned++;
  }
  return eligible ? returned / eligible : null;
}
export function dauTrend(rows, days = 7, now = Date.now()) {
  const today = Date.parse(day(now)), groups = new Map();
  for (const row of rows) {
    if (!identity(row) || rowTime(row) === null) continue;
    const key = day(rowTime(row)), date = Date.parse(key);
    if (date > today || date <= today - days * dayMs) continue;
    const users = groups.get(key) || new Set(); users.add(identity(row)); groups.set(key, users);
  }
  return [...groups].sort(([a],[b]) => a.localeCompare(b)).map(([date, users]) => ({date, count:users.size}));
}
export function filterByDays(rows, days, getDate, now = Date.now()) {
  const duration = finite(days);
  if (!Array.isArray(rows) || duration === null || duration < 0) return [];
  const end = timestamp(now), cutoff = end - duration * dayMs;
  return rows.filter(row => {
    const value = timestamp(getDate(row));
    return value !== null && value >= cutoff && value <= end;
  });
}
export function eventName(row) { return String(row.eventName ?? row.event_name ?? row.name ?? '').replace(/^monetization_/, ''); }
export function eventCount(row) {
  const measured = finite(row.eventCount ?? row.event_count ?? row.count);
  return measured === null ? (isAggregate(row) ? null : 1) : Math.max(0, measured);
}
export function isAggregate(row) { return row.syncSource === 'bigquery-analytics-sync' || row.syncBatchId || row.sourceDataset || row.eventCount !== undefined || row.event_count !== undefined; }
export function totalEventCount(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  let total = 0;
  for (const row of rows) {
    const count = eventCount(row);
    if (count === null) return null;
    total += count;
  }
  return total;
}
const impressionNames = new Set(['ad_impression','interstitial_shown','rewarded_shown','banner_shown']);
const clickNames = new Set(['ad_clicked','ad_click','interstitial_clicked','rewarded_clicked','banner_clicked']);
export const isAd = row => /^(ad_|interstitial_|rewarded_|banner_)/.test(eventName(row));
export function revenue(row) {
  const p = row.parameters || row.params || {};
  const currency = row.currency ?? row.currencyCode ?? p.currency ?? p.currency_code;
  // The current UI reports USD. Never add amounts in other/unknown currencies.
  if (currency !== 'USD') return null;
  const amount = finite(row.revenue ?? p.revenue ?? p.value);
  if (amount !== null) return amount;
  const micros = finite(row.valueMicros ?? p.value_micros ?? p.valueMicros);
  return micros === null ? null : micros / 1e6;
}
export function revenueBySource(rows, source) {
  const matching = rows.filter(row => source === 'ads' ? isAd(row) : ['purchase_success','purchase_succeeded','in_app_purchase'].includes(eventName(row)));
  const amounts = matching.map(revenue).filter(value => value !== null);
  return amounts.length ? amounts.reduce((a,b) => a+b, 0) : null;
}
export function adMetrics(rows) {
  const relevant = rows.filter(isAd);
  const hasSdkImpressions = relevant.some(row => eventName(row)==='ad_impression');
  const impressionRows = relevant.filter(row => hasSdkImpressions ? eventName(row)==='ad_impression' : impressionNames.has(eventName(row)));
  const impressions = totalEventCount(impressionRows);
  const measuredClicks = relevant.filter(row => clickNames.has(eventName(row)));
  const clicks = measuredClicks.length ? totalEventCount(measuredClicks) : null;
  const hasImpressions = relevant.some(row=>impressionNames.has(eventName(row)));
  return {impressions: hasImpressions ? impressions : null, clicks, ctr: impressions !== null && impressions > 0 && clicks !== null ? clicks/impressions : null, revenue:revenueBySource(relevant,'ads')};
}
export function placements(rows) {
  const grouped = new Map();
  for (const row of rows.filter(isAd)) {
    const p = row.parameters || row.params || {};
    const place = row.placementName || row.placement || p.placement || (row.parameterKey === 'placement' ? row.parameterValue : '') || p.source || 'Nieokreślone';
    const items = grouped.get(place) || []; items.push(row); grouped.set(place,items);
  }
  return [...grouped].map(([placement, items]) => { const metrics=adMetrics(items); return {placement, ...metrics, ecpm:metrics.revenue !== null && metrics.impressions > 0 ? metrics.revenue/metrics.impressions*1000 : null}; }).sort((a,b) => (b.impressions || 0)-(a.impressions || 0));
}
export function dailyRevenue(rows, days=7, now=Date.now()) {
  const today=Date.parse(day(now)), grouped=new Map();
  for (const row of rows) {
    // A window aggregate cannot be assigned wholesale to its lastSeen date.
    if (isAggregate(row) && !row.eventDate) continue;
    const value=revenue(row), key=day(row.eventDate || rowTime(row));
    if (value===null || !key || Date.parse(key)>today || Date.parse(key)<=today-days*dayMs) continue;
    grouped.set(key,(grouped.get(key)||0)+value);
  }
  return [...grouped].sort(([a],[b]) => a.localeCompare(b)).map(([date,revenue]) => ({date,revenue}));
}
export function ecpmTrend(rows, days=7, now=Date.now()) {
  const groups=new Map();
  for (const row of rows.filter(isAd)) {
    if (isAggregate(row) && !row.eventDate) continue;
    const key=day(row.eventDate || rowTime(row));
    if (!key || Date.parse(key)>Date.parse(day(now)) || Date.parse(key)<=Date.parse(day(now))-days*dayMs) continue;
    const items=groups.get(key)||[]; items.push(row); groups.set(key,items);
  }
  return [...groups].sort(([a],[b])=>a.localeCompare(b)).map(([date,items])=>{const m=adMetrics(items);return {date,ecpm:m.impressions>0&&m.revenue!==null?m.revenue/m.impressions*1000:null};}).filter(row=>row.ecpm!==null);
}
export function fatalCount(rows) {
  if (!rows.length) return null;
  const known = rows.filter(row => typeof row.isFatal === 'boolean' || typeof row.fatal === 'boolean');
  if (!known.length) return null;
  const fatal = known.filter(row => row.isFatal === true || row.fatal === true);
  return totalEventCount(fatal);
}
export function affectedUsers(rows) {
  if (!rows.length) return null;
  const ids=new Set(), counts=[];
  for (const row of rows) {
    const users=row.userIds || row.installationIds;
    if (Array.isArray(users)) users.forEach(id=>ids.add(id));
    else if (identity(row)) ids.add(identity(row));
    else {const count=finite(row.affectedUsers);if(count!==null)counts.push(count);else return null;}
  }
  if (!counts.length) return ids.size;
  // Distinct per-issue totals overlap; their sum/max is not an exact user total.
  return rows.length===1 ? counts[0] : null;
}
export function averageLatency(rows) {
  const values=rows.map(row=>finite(row.latency ?? row.responseTime ?? row.parameters?.latency_ms)).filter(value=>value!==null&&value>=0);
  return values.length ? values.reduce((a,b)=>a+b,0)/values.length : null;
}
export function crashRate() {
  // Crashlytics issue aggregates and completed game_history records have
  // different scopes and periods. A session-based rate cannot be derived.
  return null;
}
export function crashTrend(rows,days=7,now=Date.now()) {
  const grouped=new Map(), today=Date.parse(day(now));
  for(const row of rows) {
    if ((row.eventCount!==undefined || row.sourceTable) && !row.eventDate) continue;
    const key=day(row.eventDate || rowTime(row));
    if(!key || Date.parse(key)>today || Date.parse(key)<=today-days*dayMs)continue;
    const count = eventCount(row);
    if (count === null) continue;
    grouped.set(key,(grouped.get(key)||0)+count);
  }
  return [...grouped].sort(([a],[b])=>a.localeCompare(b)).map(([date,count])=>({date,count}));
}
export function selectModeRows(rows) {
  const mobile = row => finite(row.playCount) !== null || finite(row.openCount) !== null;
  const direct = rows.filter(row => mobile(row) || (row.sourceType !== 'analytics' && row.countType !== 'events' && row.syncSource !== 'bigquery-analytics-sync'));
  // Legacy exports merged count/sourceType into the mobile document. The
  // real mobile counter takes precedence, including an explicit zero.
  return direct.length ? direct.map(row => mobile(row) ? {
    ...row,
    playCount: finite(row.playCount) ?? 0,
    count: finite(row.playCount) ?? 0,
    countType: 'sessions',
    sourceType: 'mobile',
    syncSource: 'mobile-client',
  } : row) : rows;
}

export const formatNumber=(value,digits=0)=>finite(value)===null?'—':Number(value).toFixed(digits);
export const formatPercent=(value,digits=1)=>finite(value)===null?'—':`${(Number(value)*100).toFixed(digits)}%`;
export const formatMoney=value=>finite(value)===null?'—':`$${Number(value).toFixed(2)}`;

export function activeSnapshot(rows) {
  const isMetadata=row=>row.kind==='sync-metadata' || row.id==='analytics_sync_metadata' || row.id==='__analytics_sync__';
  const metadata=rows.find(isMetadata);
  const dataRows=rows.filter(row=>!isMetadata(row));
  const direct=dataRows.filter(row=>row.syncSource!=='bigquery-analytics-sync');
  if (!metadata?.latestBatchId) return dataRows.filter(row=>!row.syncBatchId);
  return [...direct,...rows.filter(row=>row.syncSource==='bigquery-analytics-sync' && row.syncBatchId===metadata.latestBatchId && row.kind!=='sync-metadata')];
}
export function versionOf(row) {
  const sources=[row,row.parameters,row.params,row.metadata,row.appInfo,row.app_info,row.app].filter(Boolean);
  for(const source of sources) for(const key of ['appVersion','app_version','versionName','version','displayVersion']) if(source[key])return String(source[key]);
  return '';
}
export function campaignSummary(events) {
  const grouped = new Map();
  for (const row of events) {
    const name = eventName(row);
    if (name !== 'first_open' && name !== 'session_start') continue;
    const params = row.parameters || row.params || {};
    const campaign = String(params.campaign || params.campaignName || '').trim();
    const source = String(params.campaign_source || params.source || '').trim();
    const medium = String(params.campaign_medium || params.medium || '').trim();
    const key = [campaign, source, medium].join('|');
    const current = grouped.get(key) || {campaign: campaign || '(brak nazwy kampanii)', source, medium, firstOpens: 0, sessions: 0};
    const count = eventCount(row);
    if (count === null) continue;
    if (name === 'first_open') current.firstOpens += count;
    if (name === 'session_start') current.sessions += count;
    grouped.set(key, current);
  }
  return [...grouped.values()].sort((a, b) => b.firstOpens - a.firstOpens || b.sessions - a.sessions);
}
export function releaseSummary(sessions, events, crashes, now=Date.now()) {
  const cutoff=now-30*dayMs, valid=row=>rowTime(row)!==null&&rowTime(row)>=cutoff&&rowTime(row)<=now;
  const historical=sessions.filter(row=>valid(row)&&versionOf(row));
  const starts=events.filter(row=>valid(row)&&versionOf(row)&&eventCount(row)!==null&&['session_start','game_mode_session_started','kw_session_started'].includes(eventName(row)));
  const family=['session_start','game_mode_session_started','kw_session_started'].find(name=>starts.some(row=>eventName(row)===name));
  // Prefer Firebase Analytics session starts whenever available. Saved game history
  // is only a fallback and can contain a small subset of all app usage.
  const source=starts.length ? starts.filter(row=>eventName(row)===family) : historical;
  const grouped=new Map(), seen=new Set();
  const get=version=>{const current=grouped.get(version)||{version,sessions:0,crashes:0,lastSeen:null};grouped.set(version,current);return current;};
  for(const row of source) {
    const version=versionOf(row), p=row.parameters||{}, id=row.sessionId||p.session_id||p.ga_session_id||row.id;
    if(id&&seen.has(`${version}:${id}`))continue;
    if(id)seen.add(`${version}:${id}`);
    const count=starts.length?eventCount(row):1;
    if(count===null)continue;
    const entry=get(version);entry.sessions+=count;
    if(rowTime(row)>timestamp(entry.lastSeen))entry.lastSeen=new Date(rowTime(row)).toISOString();
  }
  for(const row of crashes.filter(row=>valid(row)&&versionOf(row))) {const count=eventCount(row);if(count===null)continue;const entry=get(versionOf(row));entry.crashes+=count;if(rowTime(row)>timestamp(entry.lastSeen))entry.lastSeen=new Date(rowTime(row)).toISOString();}
  return [...grouped.values()].sort((a,b)=>b.sessions-a.sessions);
}
