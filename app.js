/* SWYPR · Spotify playlist cleaner · Solo frontend, OAuth PKCE */
const API = 'https://api.spotify.com/v1';
const DEFAULT_CLIENT_ID = '49384dc0587b46b4abec86665668027b';
const CLIENT_KEY = 'swypr:clientId';
// El Client ID es público. Nunca introducir el Client Secret en una web.
if (localStorage.getItem(CLIENT_KEY) !== DEFAULT_CLIENT_ID) {
  localStorage.removeItem('swypr:tokens');
  localStorage.setItem(CLIENT_KEY, DEFAULT_CLIENT_ID);
}
const TOKEN_KEY = 'swypr:tokens';
const VERIFIER_KEY = 'swypr:oauth-pkce';
const SCOPES = [
  'playlist-read-private', 'playlist-read-collaborative',
  'playlist-modify-private', 'playlist-modify-public', 'streaming',
  'user-read-email', 'user-read-private',
  'user-read-playback-state', 'user-modify-playback-state'
].join(' ');
const root = document.getElementById('app');
const state = {
  clientId: DEFAULT_CLIENT_ID, profile: null,
  page: 'landing', playlists: [], playlistSearch: '', playlist: null, mode: 'clean', sourceTracks: [], discoveryQuery: '', addedUris: [], modified: null,
  tracks: [], decisions: [], postponed: [], history: [],
  loading: false, loadingText: '', error: '', toast: '',
  player: null, deviceId: null, playerConnecting: false,
  audioEnabled: false, audioPaused: true, audioMessage: '',
  playbackTrack: null, positionMs: 0, exportRunning: false,
  exportProgress: '', exported: null, excluded: 0,
};
let refreshInFlight = null;
let trackTimer = null;
let playbackEpoch = 0;
let activeToastTimer = null;

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function shortTime(ms) { const sec = Math.round((ms || 0)/1000); return `${Math.floor(sec/60)}:${String(sec%60).padStart(2,'0')}`; }
function sessionKey() { return `swypr:${state.mode === 'discover' ? 'discovery' : 'session'}:${state.profile?.id}:${state.playlist?.id}`; }
function exportKey() { return `swypr:export:${state.profile?.id}:${state.playlist?.id}`; }
function addedKey() { return `swypr:added:${state.profile?.id}:${state.playlist?.id}`; }
function modKey() { return `swypr:mod:${state.profile?.id}:${state.playlist?.id}:${hashUris(state.tracks.map(t=>t.uri))}:${hashUris(state.tracks.filter((_,i)=>state.decisions[i]==='reject').map(t=>t.uri))}`; }
function sameList(a,b) { return a.length === b.length && a.every((v,i)=>v===b[i]); }
function playlistItemsPath(id) {return `/playlists/${encodeURIComponent(id)}/items`;}
function getRawTrack(row) {return row?.item || row?.track;}
function allowedUri(uri) {return /^spotify:(track|episode):[a-zA-Z0-9]+$/.test(uri || '');}
function spotifyTrack(t, key=0) {
  if (!t || t.type !== 'track' || !t.uri?.startsWith('spotify:track:')) return null;
  return {key,uri:t.uri,id:t.id,name:t.name||'Sin título',artist:(t.artists||[]).map(a=>a.name).join(', ')||'Artista desconocido',
    artistNames:(t.artists||[]).map(a=>a.name),album:t.album?.name||'Álbum desconocido',image:t.album?.images?.[0]?.url||'',
    duration:t.duration_ms||0,url:t.external_urls?.spotify||(t.id?`https://open.spotify.com/track/${t.id}`:'')};
}
function playableFromRows(rows) {return rows.map((r,i)=>r?.is_local?null:spotifyTrack(getRawTrack(r),i)).filter(Boolean);}
function currentIndex() {
  if (!state.tracks.length) return -1;
  const postponed = new Set(state.postponed);
  let i = state.decisions.findIndex((v, idx) => !v && !postponed.has(idx));
  if (i < 0 && state.postponed.length) i = state.postponed[0];
  return i;
}
function counts() {
  const keep = state.decisions.filter(v => v === 'keep').length;
  const reject = state.decisions.filter(v => v === 'reject').length;
  return {keep, reject, done: keep+reject, pending: state.tracks.length - keep - reject};
}
function currentTrack() { const i = currentIndex(); return i < 0 ? null : state.tracks[i]; }
function sessionSave() {
  if (!state.playlist || !state.profile) return;
  try { localStorage.setItem(sessionKey(), JSON.stringify({
    mode:state.mode, sourceSnapshot:state.playlist.snapshot_id||'',
    sourceTracks: state.mode === 'discover' ? state.sourceTracks : undefined,
    tracks: state.tracks, decisions: state.decisions,
    postponed: state.postponed, history: state.history.slice(-18),
    excluded: state.excluded, savedAt:new Date().toISOString()
  })); } catch { showToast('No se pudo guardar el progreso en este navegador.'); }
}

function readSession(playlist, mode='clean') {
  try {
    const prefix = mode === 'discover' ? 'discovery' : 'session';
    const saved = JSON.parse(localStorage.getItem(`swypr:${prefix}:${state.profile.id}:${playlist.id}`) || 'null');
    if (!saved || !Array.isArray(saved.tracks) || !Array.isArray(saved.decisions) || saved.tracks.length !== saved.decisions.length) return null;
    if (!saved.tracks.every(t => typeof t.uri === 'string' && t.uri.startsWith('spotify:track:'))) return null;
    if (mode === 'discover' && !Array.isArray(saved.sourceTracks)) return null;
    return saved;
  } catch { return null; }
}

function showToast(message) {
  state.toast = message;
  clearTimeout(activeToastTimer); activeToastTimer = setTimeout(() => { state.toast = ''; render(); }, 3800);
  render();
}
function setError(err, prefix = '') {
  const msg = typeof err === 'string' ? err : (err?.message || 'Ha ocurrido un error inesperado.');
  state.error = `${prefix}${msg}`; state.loading = false;
  render();
}
function getTokens() {
  try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null'); } catch { return null; }
}
function saveTokens(result, older = null) {
  const tokens = {
    access_token: result.access_token,
    refresh_token: result.refresh_token || older?.refresh_token,
    expires_at: Date.now() + (result.expires_in || 3600) * 1000,
    scope: result.scope || older?.scope || ''
  };
  localStorage.setItem(TOKEN_KEY, JSON.stringify(tokens)); return tokens;
}
function randomUrlSafe(length = 64) {
  const buf = new Uint8Array(length); crypto.getRandomValues(buf);
  return Array.from(buf, b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'[b % 66]).join('');
}
async function hashVerifier(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function redirectUri() { return `${window.location.origin}${window.location.pathname}`; }
async function login() {
  // OAuth PKCE con Client ID predeterminado; cada usuario autoriza su propia cuenta.
  const id = DEFAULT_CLIENT_ID;
  state.clientId = id;
  localStorage.setItem(CLIENT_KEY,id);
  const verifier=randomUrlSafe(64), nonce=randomUrlSafe(24);
  sessionStorage.setItem(VERIFIER_KEY,JSON.stringify({verifier,nonce}));
  const url=new URL('https://accounts.spotify.com/authorize');
  url.search=new URLSearchParams({response_type:'code',client_id:id,scope:SCOPES,
    redirect_uri:redirectUri(),code_challenge_method:'S256',code_challenge:await hashVerifier(verifier),state:nonce}).toString();
  window.location.assign(url.toString());
}

async function exchangeRedirect() {
  const params = new URLSearchParams(location.search);
  if (!params.has('code') && !params.has('error')) return;
  const err = params.get('error'), code = params.get('code'), stateParam = params.get('state');
  history.replaceState({}, '', location.pathname + location.hash);
  if (err) throw new Error(`Spotify no ha autorizado el acceso: ${err}`);
  const challenge = JSON.parse(sessionStorage.getItem(VERIFIER_KEY) || 'null');
  sessionStorage.removeItem(VERIFIER_KEY);
  if (!challenge || stateParam !== challenge.nonce) throw new Error('Falló la verificación del inicio de sesión. Prueba de nuevo.');
  if (!state.clientId) throw new Error('Falta el Client ID. Vuelve a conectarte.');
  const body = new URLSearchParams({grant_type:'authorization_code', code,
    redirect_uri:redirectUri(), client_id:state.clientId, code_verifier:challenge.verifier});
  const res = await fetch('https://accounts.spotify.com/api/token', {method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body});
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error_description || json?.error || 'No se pudo conectar con Spotify.');
  saveTokens(json);
}
async function refreshToken(force = false) {
  if (refreshInFlight) return refreshInFlight;
  const tokens = getTokens();
  if (!tokens) throw new Error('Debes conectar de nuevo tu cuenta de Spotify.');
  if (!force && tokens.expires_at > Date.now() + 50_000) return tokens.access_token;
  if (!tokens.refresh_token) throw new Error('La sesión ha caducado. Vuelve a conectar con Spotify.');
  refreshInFlight = (async () => {
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'refresh_token',refresh_token:tokens.refresh_token,client_id:state.clientId})
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error_description || 'No se ha podido renovar la sesión de Spotify.');
    return saveTokens(body, tokens).access_token;
  })();
  try { return await refreshInFlight; } finally { refreshInFlight = null; }
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
class SpotifyApiError extends Error { constructor(status, message, reason) { super(message); this.status = status; this.reason = reason; } }
async function spotify(path, options = {}, retry = 0) {
  const token = await refreshToken();
  const url = `${API}${path}`;
  const res = await fetch(url, {method:options.method || 'GET',
    headers: {'Authorization':`Bearer ${token}`, ...(options.body ? {'Content-Type':'application/json'} : {})},
    ...(options.body ? {body:JSON.stringify(options.body)} : {})});
  if (res.status === 401 && retry < 1) { await refreshToken(true); return spotify(path,options,retry+1); }
  let data = null;
  if (res.status !== 204) { const raw = await res.text(); try { data = raw ? JSON.parse(raw) : null; } catch { data = null; } }
  if (!res.ok) {
    const reason = data?.error?.reason || data?.reason;
    if (res.status === 429 && reason !== 'QUOTA_EXCEEDED' && retry < 2) {
      const wait = Number(res.headers.get('Retry-After') || '2');
      if (Number.isFinite(wait) && wait <= 12) { await sleep(Math.max(1,wait)*1000); return spotify(path,options,retry+1); }
    }
    const message = res.status === 429 ? (reason === 'QUOTA_EXCEEDED' ? 'Has alcanzado la cuota de Spotify para desarrolladores. Inténtalo cuando se renueve.' : 'Spotify está limitando las peticiones. Prueba otra vez más tarde.')
      : res.status === 403 ? 'Spotify ha denegado esta operación (403). Comprueba que eres dueño o colaborador de la playlist, que tienes Premium y que la app tiene los permisos necesarios.'
      : (typeof data?.error === 'string' ? data.error : data?.error?.message) || `Error de Spotify (${res.status}).`;
    throw new SpotifyApiError(res.status,message,reason);
  }
  return data;
}
async function getAllPages(path, limit = 50) {
  const rows = [];
  for (let offset = 0; offset < 100_000; ) {
    const separator = path.includes('?') ? '&' : '?';
    const page = await spotify(`${path}${separator}limit=${limit}&offset=${offset}`);
    const items = page?.items || [];
    rows.push(...items);
    if (!items.length || !page?.next || rows.length >= (page.total || Infinity)) break;
    offset += items.length;
  }
  return rows;
}
async function loadLibrary() {
  state.loading = true; state.loadingText = 'Buscando tus playlists…'; state.error = ''; render();
  try {
    state.profile = await spotify('/me');
    state.playlists = await getAllPages('/me/playlists');
    state.playlists.sort((a,b) => Number(b.owner?.id === state.profile.id) - Number(a.owner?.id === state.profile.id));
    state.page = 'library';
  } catch (err) { state.page = 'landing'; setError(err); }
  finally { state.loading = false; render(); }
}
async function selectPlaylist(id,useSaved=true,mode='clean') {
  const playlist=state.playlists.find(p=>p.id===id);
  if (!playlist) return;
  if (state.player && state.audioEnabled) state.player.pause().catch(()=>{});
  clearTimeout(trackTimer); playbackEpoch++;
  state.audioEnabled=false;
  state.mode=mode;
  const saved=useSaved?readSession(playlist,mode):null;
  state.error=''; state.playlist=playlist; state.exported=null; state.modified=null;
  state.audioMessage='';state.sourceTracks=[];state.discoveryQuery='';
  try {state.addedUris=JSON.parse(localStorage.getItem(addedKey())||'[]');} catch {state.addedUris=[];}
  if (saved) {
    state.tracks=saved.tracks;state.decisions=saved.decisions;
    state.sourceTracks=saved.sourceTracks||[];
    state.postponed=(saved.postponed||[]).filter(i=>Number.isInteger(i)&&i>=0&&i<saved.tracks.length&&!saved.decisions[i]);
    state.history=(saved.history||[]).slice(-18);
    state.excluded=saved.excluded||0;
    state.page='review';
    try {state.modified=JSON.parse(localStorage.getItem(modKey())||'null')?.finished?JSON.parse(localStorage.getItem(modKey())):null;}catch {}
    render();initPlayer();schedulePlayback();return;
  }
  state.loading=true;state.loadingText='Cargando las canciones de tu playlist…';render();
  try {
    const rows=await getAllPages(playlistItemsPath(id));
    const base=playableFromRows(rows);
    state.excluded=rows.length-base.length;
    if (!base.length) throw new Error('Esta playlist no contiene canciones compatibles.');
    state.tracks=mode==='discover'?[]:base;
    state.sourceTracks=mode==='discover'?base:[];
    state.decisions=Array(state.tracks.length).fill(null);
    state.postponed=[];state.history=[];state.page='review';
    sessionSave();
    if (mode==='discover') await loadRecommendations('',true);
    initPlayer();schedulePlayback();
  } catch(err) {state.page='library';setError(err,'No he podido cargar la playlist: ');}
  finally {state.loading=false;render();}
}

function snapshot() { return {decisions:[...state.decisions], postponed:[...state.postponed]}; }
function decide(value) {
  if (state.loading || state.exportRunning || state.page !== 'review') return;
  const i = currentIndex(); if (i < 0) return;
  if (value === 'later' && state.postponed.length === 1 && state.postponed[0] === i) { showToast('Esta es la última canción pendiente. Elige conservar o descartar.'); return; }
  state.history = [...state.history, snapshot()].slice(-18);
  if (value === 'later') {
    state.postponed = [...state.postponed.filter(x => x!==i), i];
  } else {
    state.decisions[i] = value;
    state.postponed = state.postponed.filter(x => x!==i);
  }
  sessionSave();
  if (currentIndex() < 0 && state.player && state.audioEnabled) {
    state.player.pause().catch(() => {});
  }
  render(); schedulePlayback();
}
function undo() {
  if (!state.history.length || state.exportRunning) return;
  const back = state.history.pop();
  state.decisions = [...back.decisions]; state.postponed = [...back.postponed];
  sessionSave(); render(); schedulePlayback();
}
function resetReview() {
  if (!confirm('¿Reiniciar las decisiones guardadas? Si la playlist ya fue modificada, se volverán a leer las canciones actuales.')) return;
  if (state.modified?.finished) {
    localStorage.removeItem(sessionKey());
    selectPlaylist(state.playlist.id,false,'clean');return;
  }
  state.decisions=Array(state.tracks.length).fill(null);
  state.postponed=[];state.history=[];state.exported=null;
  if(state.mode==='clean') localStorage.removeItem(exportKey());
  sessionSave();render();schedulePlayback();
}

function logout() {
  if (state.player) { try {state.player.pause().catch(()=>{}); state.player.disconnect();} catch {} }
  clearTimeout(trackTimer); playbackEpoch++;
  localStorage.removeItem(TOKEN_KEY);
  Object.assign(state, {profile:null,page:'landing',playlist:null,tracks:[],playlists:[],
    player:null,deviceId:null,audioEnabled:false,audioPaused:true,playbackTrack:null, error:'',mode:'clean',sourceTracks:[],addedUris:[],modified:null});
  render();
}
// Spotify deshabilitó /recommendations en las nuevas apps. Descubrimiento transparente via Search.
async function loadRecommendations(query='', append=true) {
  if (state.mode !== 'discover' || state.exportRunning) return;
  const term=query.trim().slice(0,110);
  state.loading=true;state.loadingText=term?'Buscando música en Spotify…':'Buscando temas de tus artistas…';state.error='';render();
  try {
    const searches=[];
    if (term) {
      for (const offset of [0,10,20]) searches.push({q:term,offset});
    } else {
      const artists=[...new Set(state.sourceTracks.flatMap(t=>t.artistNames?.length?t.artistNames:(t.artist||'').split(', ')).filter(Boolean))];
      for (let i=artists.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[artists[i],artists[j]]=[artists[j],artists[i]];}
      artists.slice(0,7).forEach(name=>searches.push({q:`artist:"${name.replaceAll('"','')}"`,offset:Math.floor(Math.random()*3)*10}));
    }
    const present=new Set([...state.sourceTracks,...state.tracks].map(t=>t.uri));
    const names=new Set([...state.sourceTracks,...state.tracks].map(t=>`${t.name.toLocaleLowerCase()}|${t.artist.toLocaleLowerCase()}`));
    const candidates=[];
    let blocked=0;
    for (const search of searches) {
      let response;
      try {response=await spotify(`/search?type=track&limit=10&offset=${search.offset}&q=${encodeURIComponent(search.q)}`);} 
      catch(e) {if(e.status===429||e.status===403) throw e;continue;}
      const rows=response?.tracks?.items||[];
      for (const row of rows) {
        const t=spotifyTrack(row,candidates.length+state.tracks.length);
        if (!t || present.has(t.uri)) {blocked++;continue;}
        const identity=`${t.name.toLocaleLowerCase()}|${t.artist.toLocaleLowerCase()}`;
        if (names.has(identity)) {blocked++;continue;}
        present.add(t.uri);names.add(identity);candidates.push(t);
      }
      if (candidates.length>=32) break;
    }
    if (!candidates.length) {
      state.error=term?'No se encontraron canciones nuevas con esa búsqueda. Prueba otro género o artista.':'No he encontrado canciones nuevas de esos artistas. Prueba la búsqueda manual o pide otra tanda.';
    } else {
      state.tracks.push(...candidates);
      state.decisions.push(...Array(candidates.length).fill(null));
      state.postponed=[];state.history=[];
      sessionSave();
      showToast(`He encontrado ${candidates.length} canciones nuevas para escuchar.`);
    }
  } catch(err) {state.error=`No se pudieron cargar sugerencias: ${err.message}`;}
  finally {state.loading=false;render();schedulePlayback();}
}

// Permite reintentar altas sin duplicar temas incluso cuando la petición anterior falló.
async function addRecommendations() {
  if (state.exportRunning || state.mode!=='discover') return;
  const wanted=[...new Set(state.tracks.filter((_,i)=>state.decisions[i]==='keep').map(t=>t.uri))]
    .filter(uri=>!state.addedUris.includes(uri));
  if(!wanted.length){showToast('No hay canciones nuevas seleccionadas por añadir.');return;}
  if(!confirm(`¿Añadir hasta ${wanted.length} canciones aceptadas a «${state.playlist.name}»? No se eliminará ninguna canción existente.`))return;
  state.exportRunning=true;state.error='';state.exportProgress='Comprobando canciones existentes…';render();
  try {
    if (state.playlist.owner?.id !== state.profile.id && !state.playlist.collaborative) throw new Error('Solo puedes editar una playlist propia o colaborativa.');
    let rows=await getAllPages(playlistItemsPath(state.playlist.id));
    const seen=new Set(rows.map(r=>getRawTrack(r)?.uri));
    const missing=wanted.filter(uri=>!seen.has(uri));
    for(let i=0;i<missing.length;i+=100){
      state.exportProgress=`Añadiendo ${Math.min(i+100,missing.length)} de ${missing.length} canciones…`;render();
      await spotify(playlistItemsPath(state.playlist.id),{method:'POST',body:{uris:missing.slice(i,i+100)}});
    }
    rows=await getAllPages(playlistItemsPath(state.playlist.id));
    const now=new Set(rows.map(r=>getRawTrack(r)?.uri));
    if (!wanted.every(uri=>now.has(uri))) throw new Error('No se ha podido verificar que todas estén añadidas. Reintenta: solo se enviarán las que falten.');
    state.addedUris=[...new Set([...state.addedUris,...wanted])];
    localStorage.setItem(addedKey(),JSON.stringify(state.addedUris));
    sessionSave();showToast(`¡${missing.length} nuevas canciones añadidas! (${wanted.length-missing.length} ya estaban).`);
  } catch(err){setError(err,'No se han podido añadir todas las canciones: ');}
  finally{state.exportRunning=false;state.exportProgress='';render();}
}

function injectSdk() {
  return new Promise((resolve,reject) => {
    if (window.Spotify) return resolve(window.Spotify);
    const timeout = setTimeout(() => reject(new Error('El reproductor de Spotify no ha respondido. Revisa bloqueadores de contenido.')),18000);
    const existing = window.onSpotifyWebPlaybackSDKReady;
    window.onSpotifyWebPlaybackSDKReady = () => { clearTimeout(timeout); existing?.(); resolve(window.Spotify); };
    if (!document.querySelector('script[data-spotify-sdk]')) {
      const script = document.createElement('script'); script.src = 'https://sdk.scdn.co/spotify-player.js';
      script.dataset.spotifySdk = 'true'; script.onerror = () => { clearTimeout(timeout);reject(new Error('No se ha podido cargar el reproductor oficial de Spotify.')); };
      document.head.appendChild(script);
    }
  });
}
async function initPlayer() {
  if (state.player || state.playerConnecting || !state.profile) return;
  state.playerConnecting = true; render();
  try {
    const SDK = await injectSdk();
    if (!state.profile) return;
    const player = new SDK.Player({name:'SWYPR · reproductor web',getOAuthToken: async cb => {
      try { cb(await refreshToken()); } catch(err) { state.audioMessage = err.message; render(); }
    },volume:0.65});
    state.player = player;
    player.addListener('ready', ({device_id}) => {state.deviceId = device_id; state.playerConnecting = false; render();});
    player.addListener('not_ready', () => {state.deviceId = null; state.audioMessage = 'El reproductor se ha desconectado. Recarga la página para volver a intentarlo.';render();});
    player.addListener('player_state_changed', data => {
      if (!data) return;
      state.audioPaused = data.paused; state.positionMs = data.position || 0;
      state.playbackTrack = data.track_window?.current_track?.uri || null;
      updatePlaybackUi();
    });
    player.addListener('autoplay_failed', () => {state.audioMessage = 'El navegador ha bloqueado la reproducción automática. Pulsa «Activar audio» de nuevo.';render();});
    for (const code of ['initialization_error','authentication_error','account_error','playback_error']) {
      player.addListener(code, ({message}) => {state.audioMessage = `${code}: ${message}`;render();});
    }
    const connected = await player.connect();
    if (!connected) throw new Error('Spotify no permite iniciar el reproductor. Comprueba Premium y los permisos del navegador.');
  } catch (err) {state.audioMessage = err.message; state.player = null; state.playerConnecting = false; render();}
}
function updatePlaybackUi() {
  const button = document.querySelector('[data-action="toggle-audio"]');
  if (button) {button.textContent = state.audioPaused ? '▶ Continuar' : 'Ⅱ Pausar';}
}
function schedulePlayback() {
  clearTimeout(trackTimer);
  const epoch = ++playbackEpoch;
  const t = currentTrack();
  if (!state.audioEnabled || !state.deviceId || !t) return;
  trackTimer = setTimeout(() => playCurrent(epoch), 270);
}
async function playCurrent(epoch) {
  if (epoch !== playbackEpoch) return;
  const t = currentTrack();
  if (!t || !state.deviceId) return;
  try {
    await spotify(`/me/player/play?device_id=${encodeURIComponent(state.deviceId)}`, {method:'PUT',body:{uris:[t.uri],position_ms:0}});
    if (epoch === playbackEpoch) {state.audioMessage = ''; state.audioPaused = false;updatePlaybackUi();}
  } catch(err) {
    if (epoch === playbackEpoch) {state.audioMessage = `No se ha podido reproducir «${t.name}»: ${err.message}`;render();}
  }
}
async function activateAudio() {
  if (!state.player || !state.deviceId) return;
  try {
    // Importante: activateElement ocurre directamente dentro del click del usuario.
    state.player.activateElement();
    state.audioEnabled = true; state.audioMessage = ''; render();
    await spotify('/me/player',{method:'PUT',body:{device_ids:[state.deviceId],play:false}});
    schedulePlayback();
  } catch(err) {state.audioMessage = err.message;render();schedulePlayback();}
}
async function toggleAudio() {
  if (!state.player) return;
  try {await state.player.togglePlay();} catch(err) {state.audioMessage=err.message;render();}
}
async function seekTo(frac) {
  const t = currentTrack(); if (!state.player || !t) return;
  try { await state.player.seek(Math.floor((t.duration || 1)*frac)); }
  catch(err) {state.audioMessage=err.message;render();}
}
function hashUris(uris) {
  let hash=2166136261; for(const s of uris) for(let i=0;i<s.length;i++){hash^=s.charCodeAt(i);hash=Math.imul(hash,16777619);} return (hash>>>0).toString(16);
}
async function exportPlaylist() {
  if (state.exportRunning || currentIndex()>=0 || state.mode!=='clean') return;
  const uris=state.tracks.filter((_,i)=>state.decisions[i]==='keep').map(t=>t.uri);
  if(!uris.length){showToast('No has conservado ninguna canción para exportar.');return;}
  state.exportRunning=true;state.error='';state.exportProgress='Preparando nueva playlist…';render();
  try {
    const job=await makePlaylistCopy(`${state.playlist.name} · Depurada`,
      `Playlist depurada con SWYPR. Original intacta.`,uris,exportKey());
    state.exported=job;showToast('¡Playlist nueva creada! La original no se ha modificado.');
  } catch(err){setError(err,'No se ha podido terminar la exportación: ');}
  finally{state.exportRunning=false;state.exportProgress='';render();}
}

// La copia se crea por lotes y verifica el contenido real para evitar duplicados al reintentar.
async function makePlaylistCopy(name,description,uris,key) {
  let job=JSON.parse(localStorage.getItem(key)||'null');
  const signature=hashUris(uris);
  if(job&&(job.signature!==signature||job.total!==uris.length))
    throw new Error('Hay una copia anterior con otro contenido. Abre o termina esa exportación antes de repetir.');
  if(!job){
    const created=await spotify('/me/playlists',{method:'POST',body:{name,public:false,description}});
    job={id:created.id,url:created.external_urls?.spotify||`https://open.spotify.com/playlist/${created.id}`,signature,total:uris.length};
    localStorage.setItem(key,JSON.stringify(job));
  }
  const existing=await getAllPages(playlistItemsPath(job.id));
  const present=existing.map(row=>getRawTrack(row)?.uri);
  if(present.length>uris.length || present.some((uri,i)=>uri!==uris[i]))
    throw new Error('La playlist de destino cambió manualmente. No añadiré duplicados.');
  for(let offset=present.length;offset<uris.length;offset+=100){
    state.exportProgress=`Guardando canciones ${offset+1}–${Math.min(offset+100,uris.length)} de ${uris.length}…`;render();
    await spotify(playlistItemsPath(job.id),{method:'POST',body:{uris:uris.slice(offset,offset+100)}});
  }
  return job;
}

async function modifyOriginal() {
  if (state.exportRunning || state.mode!=='clean' || currentIndex()>=0) return;
  if (state.playlist.owner?.id!==state.profile.id && !state.playlist.collaborative) {showToast('No tienes permiso para modificar esta playlist.');return;}
  const rejected=[...new Set(state.tracks.filter((_,i)=>state.decisions[i]==='reject').map(t=>t.uri))];
  const keepSet=new Set(state.tracks.filter((_,i)=>state.decisions[i]==='keep').map(t=>t.uri));
  if (rejected.some(uri=>keepSet.has(uri))) {
    setError('Hay canciones duplicadas con decisiones diferentes. Spotify elimina todas las apariciones de una misma canción: crea una playlist nueva para respetar esas decisiones.');return;
  }
  if(!rejected.length){showToast('No has descartado canciones: la playlist original ya está como quieres.');return;}
  if(!confirm(`VAS A MODIFICAR LA PLAYLIST ORIGINAL «${state.playlist.name}».

Se eliminarán ${rejected.length} canciones distintas (${counts().reject} descartes).

No se creará ninguna copia de seguridad. Esta acción no tiene deshacer; si prefieres conservar la original, usa «Crear una nueva playlist».

¿Continuar?`)) return;
  state.exportRunning=true;state.error='';state.exportProgress='Verificando la playlist original…';render();
  try {
    let job=JSON.parse(localStorage.getItem(modKey())||'null');
    if (job?.finished){state.modified=job;showToast('Esta limpieza ya se aplicó antes.');return;}
    // No editar si alguien cambió el conjunto de temas durante la revisión.
    const initial=state.tracks.map(t=>t.uri);
    let rows=await getAllPages(playlistItemsPath(state.playlist.id));
    const already=new Set(job?.completed||[]);
    let current=playableFromRows(rows).map(t=>t.uri);
    let expected=initial.filter(uri=>!already.has(uri));
    if(!sameList(current,expected)) {
      // Recuperación ante fallo de red tras un lote aplicado pero no confirmado.
      if(job){
        const pending=rejected.filter(uri=>!already.has(uri));const batch=pending.slice(0,100);
        if(batch.length && sameList(current,expected.filter(uri=>!new Set(batch).has(uri)))) {
          job.completed=[...already,...batch];localStorage.setItem(modKey(),JSON.stringify(job));
          expected=current;
        }
      }
      if(!sameList(current,expected)) throw new Error('La playlist original ha cambiado desde la revisión. No he borrado nada nuevo. Vuelve a cargarla para evitar errores.');
    }
    if(!job){
      // No se crea backup. El usuario ya puede elegir «Crear una nueva playlist».
      // Solo guardamos el progreso local para reanudar con seguridad una eliminación interrumpida.
      job={completed:[],url:`https://open.spotify.com/playlist/${state.playlist.id}`,total:rejected.length};
      localStorage.setItem(modKey(),JSON.stringify(job));
    }
    for(let i=job.completed.length;i<rejected.length;i+=100){
      const batch=rejected.slice(i,i+100);
      state.exportProgress=`Eliminando ${Math.min(i+100,rejected.length)} de ${rejected.length} temas descartados…`;render();
      const metadata=await spotify(`/playlists/${encodeURIComponent(state.playlist.id)}`);
      // La comprobación de contenidos evita borrar sobre versiones ya modificadas por otra persona.
      const actual=playableFromRows(await getAllPages(playlistItemsPath(state.playlist.id))).map(t=>t.uri);
      if(!sameList(actual,initial.filter(uri=>!new Set(job.completed).has(uri))))
        throw new Error('La playlist cambió mientras se guardaba. El proceso se ha detenido: reintenta para comprobar qué falta.');
      await spotify(playlistItemsPath(state.playlist.id),{method:'DELETE',body:{items:batch.map(uri=>({uri})),snapshot_id:metadata.snapshot_id}});
      job.completed.push(...batch);localStorage.setItem(modKey(),JSON.stringify(job));
    }
    const after=playableFromRows(await getAllPages(playlistItemsPath(state.playlist.id))).map(t=>t.uri);
    if(!sameList(after,initial.filter(uri=>!new Set(rejected).has(uri))))
      throw new Error('La operación terminó, pero la verificación detectó cambios. Consulta la playlist en Spotify antes de volver a intentarlo.');
    job.finished=true;job.finishedAt=new Date().toISOString();localStorage.setItem(modKey(),JSON.stringify(job));
    state.modified=job;showToast('La playlist original se ha depurado correctamente.');
  }catch(err){setError(err,'No se pudo modificar la original: ');}
  finally{state.exportRunning=false;state.exportProgress='';render();}
}

function icon(name, size=20) {
  const p = {
    arrow:`<path d="M5 12h14M12 5l7 7-7 7"/>`,
    spotify:`<path d="M4 9c6-2.6 12-1.9 16 1M5 13c5-2 10-1.3 14 1M6.5 17c4-1.4 8-1 11 1"/>`,
    check:`<path d="m5 12 4 4L19 6"/>`,
    close:`<path d="M5 5l14 14M19 5 5 19"/>`,
    undo:`<path d="M9 14 4 9l5-5M4 9h9a7 7 0 0 1 0 14"/>`,
    clock:`<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>`,
    play:`<path d="m9 5 11 7-11 7z"/>`,
    headphones:`<path d="M3 14v-3a9 9 0 0 1 18 0v3M3 14v5h5v-7H3v2Zm18 0v5h-5v-7h5v2Z"/>`,
    external:`<path d="M14 5h5v5M10 14l9-9M19 14v5H5V5h5"/>`,
    list:`<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>`,
    arrowleft:`<path d="m12 19-7-7 7-7M5 12h14"/>`,
    lock:`<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3"/>`,
    music:`<path d="M9 18V5l12-2v13M9 18a3 3 0 1 1-3-3c1.7 0 3 1.3 3 3Zm12-2a3 3 0 1 1-3-3c1.7 0 3 1.3 3 3Z"/>`,
    save:`<path d="M5 3h13l3 3v15H3V3h2Zm2 0v7h10V3M7 21v-8h10v8"/>`,
    help:`<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 5 2c-2 1-2 2.5-2 3M12 18h.01"/>`,
    refresh:`<path d="M20 11a8 8 0 0 0-14-5L4 8M4 4v4h4M4 13a8 8 0 0 0 14 5l2-2m0 4v-4h-4"/>`
  };
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.85" fill="none" stroke-linecap="round" stroke-linejoin="round">${p[name] || p.music}</svg>`;
}
function art(track, klass='') {
  return track?.image ? `<img class="album-image ${klass}" src="${escapeHtml(track.image)}" loading="eager" alt="Carátula de ${escapeHtml(track.album)}">` : `<div class="album-fallback ${klass}">${icon('music',48)}</div>`;
}
function header() {
  const logged = Boolean(state.profile);
  return `<header class="topbar"><div class="nav-wrap"><a class="brand" href="#" data-action="home" aria-label="SWYPR inicio"><span class="brand-emblem">${icon('spotify',23)}</span><span>SWYPR<span class="brand-dot">.</span></span></a>
    <div class="topbar-right"><div class="topbar-eyebrow">THE PLAYLIST CLEANER <span class="eyebrow-star">✦</span></div>${logged ? `<div class="user-chip"><span class="user-status"></span><span>${escapeHtml(state.profile.display_name || state.profile.id)}</span></div><button class="icon-text subtle" data-action="logout" title="Desconectar Spotify">Salir</button>` : `<span class="guest-chip">PERSONAL EDITION / 01</span>`}</div></div></header>`;
}
function landing() {
  return `<main class="landing shell"><section class="hero"><div class="hero-text"><div class="kicker"><span class="kicker-line"></span> TU MÚSICA, TU CRITERIO</div><h1>Quédate<br>con lo <em>bueno.</em></h1><p class="hero-subtitle">Escucha cada canción automáticamente, decide con un gesto, limpia tus playlists o descubre temas nuevos.</p><div class="pill-row"><span>↖ IZQUIERDA: CONSERVAR</span><span>↗ DERECHA: DESCARTAR</span></div>
    <div class="connect-panel"><div class="connect-panel-top"><div><span class="panel-label">PASO 01 / CONECTAR</span><h2>Tu Spotify, tus reglas.</h2></div>${icon('headphones',27)}</div><p class="connected-hint">Tu app de Spotify Developers ya está configurada. Conecta tu cuenta de forma segura.</p><div class="connect-row"><button class="button button-green" data-action="login">CONECTAR CON SPOTIFY ${icon('arrow',18)}</button></div><div class="connect-foot">${icon('lock',15)} Login oficial de Spotify · SWYPR nunca recibe tu contraseña.</div></div>
    <div class="setup-note">Configura como Redirect URI en Spotify Developers: <button class="copy-url" data-action="copy-redirect"><code>${escapeHtml(redirectUri())}</code> <span>Copiar</span></button></div></div>
    <div class="hero-demo"><div class="decor-text">THE ART OF LETTING GO</div><div class="hero-record"><div class="record-outer"><div class="record-middle"><div class="record-inner"><span>SWYPR<br><small>VOL. 003</small></span></div></div></div></div><div class="float-stamp">LISTEN.<br>DECIDE.<br>REPEAT. <span>↗</span></div><div class="hero-note">LESS SCROLLING. MORE MUSIC.</div></div></section>
    <section class="feature-strip"><div><span class="feature-number">01</span><b>Escucha y decide</b><small>Reproducción automática · Spotify Premium</small></div><div><span class="feature-number">02</span><b>Dos modos de limpiar</b><small>Crear una nueva o actualizar la original</small></div><div><span class="feature-number">03</span><b>Descubre temas</b><small>Explora por tus artistas o busca nueva música</small></div></section></main>`;
}

function library() {
  const query=state.playlistSearch.toLocaleLowerCase('es');
  const entries=state.playlists.filter(p=>(p.name||'').toLocaleLowerCase('es').includes(query));
  return `<main class="shell library-page"><section class="section-heading"><div class="kicker"><span class="kicker-line"></span> PASO 02 / SELECCIONAR</div><div class="heading-split"><div><h1>Tu música.<br><em>Tu elección.</em></h1><p>Elige si quieres depurar una lista o buscar canciones para ampliarla.</p></div><div class="library-total"><strong>${state.playlists.length}</strong><span>PLAYLISTS ENCONTRADAS</span></div></div></section>
  <div class="library-toolbar"><div class="search-wrap">⌕ <input id="playlist-search" aria-label="Buscar playlist" value="${escapeHtml(state.playlistSearch)}" placeholder="Buscar una playlist..." autocomplete="off" /></div><div class="tip">${icon('help',17)} Solo listas propias o colaborativas con acceso de Spotify</div></div>
  <div class="playlist-grid">${entries.map(p=>{
    const canRead=p.owner?.id===state.profile.id||p.collaborative;
    const saved=readSession(p,'clean');const progress=saved?saved.decisions.filter(Boolean).length:0;
    const discovered=readSession(p,'discover');
    const count=p.items?.total??p.tracks?.total??null;
    const artwork=p.images?.[0]?.url;
    return `<div class="playlist-tile ${canRead?'':'playlist-restricted'}"><div class="playlist-art">${artwork?`<img alt="" src="${escapeHtml(artwork)}" loading="lazy">`:icon('music',45)}<span class="tile-arrow">${icon('arrow',19)}</span></div><div class="tile-content"><h3>${escapeHtml(p.name)}</h3><p>${count===null?'Cantidad desconocida':`${count} canciones`} · ${escapeHtml(p.owner?.display_name||'Spotify')}</p><div class="playlist-modes"><button data-playlist="${escapeHtml(p.id)}" data-mode="clean" class="mode-button mode-clean">${icon('check',15)} ${saved?`Continuar limpieza (${progress})`:'Limpiar playlist'}</button><button data-playlist="${escapeHtml(p.id)}" data-mode="discover" class="mode-button mode-discover">${icon('music',15)} ${discovered?'Seguir descubriendo':'Descubrir canciones'}</button></div>${!canRead?'<span class="tile-restricted">SPOTIFY PUEDE RESTRINGIR ESTA PLAYLIST</span>':''}</div></div>`;
  }).join('')||'<div class="empty-results">No hay playlists que coincidan con tu búsqueda.</div>'}</div></main>`;
}

function review() {
  const c = counts(), n = state.tracks.length, idx = currentIndex();
  if (idx < 0) return finished();
  const t = state.tracks[idx];
  return `<main class="shell review-page"><div class="review-top"><button class="back" data-action="library">${icon('arrowleft',17)} MIS PLAYLISTS</button><div class="review-label">${state.mode==='discover'?'DESCUBRIENDO CANCIONES':'SESIÓN DE LIMPIEZA'} <span> / </span> ${escapeHtml(state.playlist.name)}</div><button class="text-link" data-action="reset">Reiniciar sesión ${icon('refresh',15)}</button></div>
  <div class="progress-block"><div class="progress-stat"><div><span class="micro-label">TU PROGRESO</span><h2>${c.done} <span>/ ${n}</span></h2></div><div class="progress-keep"><span><i class="mini-green"></i> ${c.keep} conservadas</span><span><i class="mini-red"></i> ${c.reject} descartadas</span><span>${c.pending} pendientes</span></div></div><div class="progress-rail"><span style="width:${n?100*c.done/n:0}%"></span></div></div>
  <div class="review-content"><aside class="review-aside left-aside"><div class="index-label">NOW PLAYING <span>✳</span></div><h2>¿Se<br>queda?</h2><p>${state.mode==='discover'?'Escucha las propuestas. A la izquierda las seleccionas para añadir; a la derecha las descartas.':'Deja que suene. Si te sigue gustando, guárdala. Si ya no conecta contigo, fuera.'}</p><div class="side-line"></div><div class="legend-item"><span class="legend-arrow left">↙</span><div><strong>IZQUIERDA</strong><small>Se queda</small></div></div><div class="legend-item"><span class="legend-arrow right">↗</span><div><strong>DERECHA</strong><small>Se va</small></div></div><div class="side-scribble">trust your ears <span>↗</span></div></aside>
  <div class="card-column"><div class="deck-wrap"><div class="deck-shadow deck-shadow-back"></div><div class="deck-shadow deck-shadow-front"></div><article class="swipe-card" id="swipe-card" tabindex="0" aria-label="Canción: ${escapeHtml(t.name)} de ${escapeHtml(t.artist)}"><span class="swipe-indicator indicator-keep">✓ SE QUEDA</span><span class="swipe-indicator indicator-reject">✕ SE VA</span><div class="art-frame">${art(t)}</div><div class="song-info"><div class="song-tag"><span class="live-dot"></span> EN REVISIÓN <span class="song-number">${String(idx+1).padStart(3,'0')} / ${String(n).padStart(3,'0')}</span></div><h2>${escapeHtml(t.name)}</h2><p>${escapeHtml(t.artist)}</p><div class="track-meta"><span>${escapeHtml(t.album)}</span><span>${shortTime(t.duration)}</span></div></div></article></div>
  <div class="audio-zone">${state.audioMessage ? `<div class="audio-alert" role="alert">${escapeHtml(state.audioMessage)}</div>` : ''}
  ${!state.audioEnabled ? `<button class="audio-start" data-action="activate" ${!state.deviceId?'disabled':''}>${icon('headphones',19)} ${state.playerConnecting?'Conectando reproductor…':state.deviceId?'ACTIVAR AUDIO Y ESCUCHAR':'ESPERANDO A SPOTIFY…'}</button>` : `<div class="audio-controls"><span class="sound-bars"><i></i><i></i><i></i></span><button data-action="toggle-audio" title="Pausar/continuar">${state.audioPaused?'▶ Continuar':'Ⅱ Pausar'}</button><button data-action="seek-half" title="Ir a la mitad de la canción">½ Ir a la mitad</button><button data-action="seek-start" title="Volver al principio">↺ 0:00</button></div>`}
  ${t.url ? `<a class="spotify-track-link" href="${escapeHtml(t.url)}" target="_blank" rel="noopener noreferrer">Escuchar en Spotify ${icon('external',13)}</a>` : ''}</div>
  <div class="action-buttons"><button class="action-circle action-keep" data-action="keep" aria-label="Conservar canción" title="Conservar (←)">${icon('check',32)}</button><button class="action-circle action-undo" data-action="undo" aria-label="Deshacer" title="Deshacer (Z)" ${!state.history.length?'disabled':''}>${icon('undo',23)}</button><button class="action-circle action-later" data-action="later" aria-label="Decidir después" title="Después (↓)">${icon('clock',25)}</button><button class="action-circle action-reject" data-action="reject" aria-label="Descartar canción" title="Descartar (→)">${icon('close',32)}</button></div>
  <div class="action-labels"><span>CONSERVAR</span><span>DESHACER</span><span>DESPUÉS</span><span>DESCARTAR</span></div></div>
  <aside class="review-aside right-aside"><div class="side-summary"><div class="index-label">YOUR SESSION <span>✦</span></div><div class="mini-list"><div><span>${state.mode==='discover'?'ACEPTADAS':'CONSERVADAS'}</span><strong>${c.keep}</strong></div><div><span>${state.mode==='discover'?'IGNORADAS':'DESCARTADAS'}</span><strong>${c.reject}</strong></div><div><span>SIN DECIDIR</span><strong>${c.pending}</strong></div></div><p>${icon('save',16)} Progreso guardado automáticamente en este navegador.</p></div><div class="shortcuts"><span>ATAJOS</span><div><kbd>←</kbd> Conservar</div><div><kbd>→</kbd> Descartar</div><div><kbd>↓</kbd> Después</div><div><kbd>Z</kbd> Deshacer</div><div><kbd>Espacio</kbd> Pausa</div></div></aside></div>
  ${state.excluded ? `<div class="footnote">${state.excluded} elementos locales, no disponibles o no musicales omitidos de esta revisión.</div>`:''}</main>`;
}
function finished() {
  const c=counts();
  const sample=state.tracks.filter((_,i)=>state.decisions[i]==='keep').slice(0,6);
  const disabled=state.exportRunning?'disabled':'';
  if(state.mode==='discover') {
    const pendingToAdd=[...new Set(state.tracks.filter((_,i)=>state.decisions[i]==='keep').map(t=>t.uri))].filter(uri=>!state.addedUris.includes(uri));
    return `<main class="shell finish-page"><div class="kicker"><span class="kicker-line"></span> EXPLORA NUEVA MÚSICA</div><div class="finish-hero"><span class="finish-star">✳</span><h1>Nuevos<br><em>temazos.</em></h1><p>Has escuchado ${state.tracks.length} sugerencias para «${escapeHtml(state.playlist.name)}». Puedes añadir las aceptadas o pedir otra tanda.</p></div>
    <div class="finish-stats"><div><strong>${c.keep}</strong><span>ACEPTADAS</span></div><div><strong>${c.reject}</strong><span>IGNORADAS</span></div><div><strong>${state.addedUris.length}</strong><span>AÑADIDAS HISTÓRICAMENTE</span></div></div>
    <div class="finish-actions"><button class="button button-green export-button" data-action="add-recommendations" ${disabled||!pendingToAdd.length?'disabled':''}>${state.exportRunning?escapeHtml(state.exportProgress):`Añadir ${pendingToAdd.length} canciones a la playlist`} ${icon('arrow',20)}</button><div class="export-detail">${icon('lock',16)} Solo se añadirán canciones aceptadas que aún no estén en la playlist.</div></div>
    ${discoveryPanel()}
    <div class="finish-music"><h3>ALGUNAS CANCIONES ACEPTADAS</h3><div class="finish-grid">${sample.map(t=>`<div>${art(t)}<span>${escapeHtml(t.name)}<small>${escapeHtml(t.artist)}</small></span></div>`).join('')||'<p>Aún no has aceptado ninguna.</p>'}</div></div>
    <div class="finish-footer"><button class="back" data-action="library">${icon('arrowleft',17)} OTRA PLAYLIST</button></div></main>`;
  }
  const modified=state.modified?.finished;
  return `<main class="shell finish-page"><div class="kicker"><span class="kicker-line"></span> SELECCIÓN COMPLETADA</div><div class="finish-hero"><span class="finish-star">✳</span><h1>Solo los<br><em>temazos.</em></h1><p>Has revisado «${escapeHtml(state.playlist.name)}». Elige dónde aplicar las decisiones.</p></div><div class="finish-stats"><div><strong>${c.keep}</strong><span>SE QUEDAN</span></div><div><strong>${c.reject}</strong><span>SE VAN</span></div><div><strong>${state.tracks.length}</strong><span>REVISADAS</span></div></div>
    <div class="finish-actions"><div class="result-options">
      <div class="save-choice"><h3>Crear una nueva playlist</h3><p>La original permanece intacta. La nueva lista será privada.</p>${state.exported?`<div class="success-box">${icon('check',19)} Playlist creada <a href="${escapeHtml(state.exported.url)}" target="_blank" rel="noopener noreferrer">Abrir ${icon('external',15)}</a></div>`:`<button class="button button-green" data-action="export" ${disabled||!c.keep?'disabled':''}>${state.exportRunning?escapeHtml(state.exportProgress):`Crear playlist · ${c.keep} canciones`} ${icon('arrow',16)}</button>`}</div>
      <div class="save-choice save-danger"><h3>Modificar la original</h3><p>Elimina las descartadas de esta playlist sin crear copias adicionales. No se puede deshacer.</p>${modified?`<div class="success-box">${icon('check',19)} Original actualizada · <a href="${escapeHtml(state.modified.url || `https://open.spotify.com/playlist/${state.playlist.id}`)}" target="_blank" rel="noopener noreferrer">Abrir en Spotify ${icon('external',15)}</a></div>`:`<button class="button button-outline" data-action="modify-original" ${disabled||!c.reject?'disabled':''}>${state.exportRunning?escapeHtml(state.exportProgress):`Eliminar ${c.reject} descartadas de la original`} ${icon('arrow',16)}</button>`}</div>
    </div><div class="export-detail">${icon('lock',16)} Modificar la original requiere confirmación y no crea backup. Si hay duplicados con decisiones contradictorias, se bloqueará por seguridad.</div></div>
    <div class="finish-music"><h3>ALGUNAS DE LAS QUE SE QUEDAN</h3><div class="finish-grid">${sample.map(t=>`<div>${art(t)}<span>${escapeHtml(t.name)}<small>${escapeHtml(t.artist)}</small></span></div>`).join('')||'<p>No has conservado canciones.</p>'}</div></div>
    <div class="finish-footer"><button class="back" data-action="library">${icon('arrowleft',17)} ELEGIR OTRA PLAYLIST</button><button class="text-link" data-action="reset">Repetir revisión ${icon('refresh',16)}</button></div></main>`;
}

function discoveryPanel() {
  return `<section class="discovery-panel"><div><span class="panel-label">SIGUE DESCUBRIENDO</span><h3>¿Otra ronda?</h3><p>El modo «Mis artistas» muestra temas que no están en tu lista. Para ampliar la búsqueda, introduce un género, artista o estilo.</p></div>
  <div class="discovery-controls"><button class="button button-outline" data-action="more-recommendations">${icon('refresh',17)} Más canciones de mis artistas</button><div class="discovery-search"><input id="discovery-query" value="${escapeHtml(state.discoveryQuery)}" placeholder="Ej.: punk rock, indie 2000, reggae..." maxlength="110" aria-label="Búsqueda musical"><button class="button button-green" data-action="search-recommendations">Buscar ${icon('arrow',16)}</button></div></div>
  <small>No son recomendaciones algorítmicas de Spotify: se obtienen mediante su búsqueda de canciones.</small></section>`;
}

function render() {
  root.innerHTML = `${header()}${state.error ? `<div class="global-error" role="alert"><span>${icon('help',21)} ${escapeHtml(state.error)}</span><button data-action="dismiss-error" aria-label="Cerrar aviso">✕</button></div>` : ''}
    ${state.loading ? `<div class="loading-view"><div class="loading-orbit">${icon('spotify',55)}</div><h2>${escapeHtml(state.loadingText)}</h2><p>Un segundo de música, por favor.</p></div>`
    : state.page === 'library' ? library() : state.page === 'review' ? review() : landing()}
    ${state.toast ? `<div class="toast" role="status">${icon('check',18)} ${escapeHtml(state.toast)}</div>` : ''}
    <footer class="site-footer"><div class="shell"><span>SWYPR<span class="brand-dot">.</span></span><span>HECHO PARA ESCUCHAR MEJOR, NO PARA ESCUCHAR MÁS.</span><a href="https://open.spotify.com/" target="_blank" rel="noopener noreferrer">Powered by Spotify ${icon('external',13)}</a></div></footer>`;
  // finished() se renderiza cuando una sesión de revisión está completada.
  if (!state.loading && state.page==='review' && currentIndex()<0) {
    const main = root.querySelector('main'); if (main) main.outerHTML = finished();
  }
  bindEvents();
}
function bindEvents() {
  root.querySelectorAll('[data-action]').forEach(el => el.addEventListener('click', () => {
    const act = el.dataset.action;
    if (act === 'login') login().catch(setError);
    if (act === 'logout') logout();
    if (act === 'dismiss-error') {state.error='';render();}
    if (act === 'library' || act === 'home') {
      if (state.page === 'review' && state.player && state.audioEnabled) {state.player.pause().catch(() => {});}
      state.audioEnabled = false; clearTimeout(trackTimer); playbackEpoch++;
      if (state.profile) {state.page='library';state.error='';render();} else {state.page='landing';render();}
    }
    if (act === 'keep') decide('keep');
    if (act === 'reject') decide('reject');
    if (act === 'later') decide('later');
    if (act === 'undo') undo();
    if (act === 'reset') resetReview();
    if (act === 'export') exportPlaylist();
    if (act === 'modify-original') modifyOriginal();
    if (act === 'add-recommendations') addRecommendations();
    if (act === 'more-recommendations') loadRecommendations('');
    if (act === 'search-recommendations') loadRecommendations(state.discoveryQuery);
    if (act === 'activate') activateAudio();
    if (act === 'toggle-audio') toggleAudio();
    if (act === 'seek-half') seekTo(.5);
    if (act === 'seek-start') seekTo(0);
    if (act === 'copy-redirect') {navigator.clipboard.writeText(redirectUri()).then(()=>showToast('Redirect URI copiada al portapapeles.')).catch(()=>showToast('Selecciona y copia manualmente la dirección.'));}
  }));
  root.querySelectorAll('[data-playlist]').forEach(el => el.addEventListener('click', () => selectPlaylist(el.dataset.playlist,true,el.dataset.mode||'clean')));
  const query = root.querySelector('#playlist-search');
  if (query) query.addEventListener('input',e => {
    state.playlistSearch = e.target.value;
    const pos = e.target.selectionStart;render();
    const next = root.querySelector('#playlist-search'); if (next) {next.focus();next.setSelectionRange(pos,pos);}
  });
  const dq=root.querySelector('#discovery-query');
  if(dq) { dq.addEventListener('input',e=>{state.discoveryQuery=e.target.value;});dq.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();loadRecommendations(state.discoveryQuery);}}); }
  bindSwipe();
}
function bindSwipe() {
  const card = root.querySelector('#swipe-card'); if (!card) return;
  let pointer=null, originX=0, originY=0, dx=0;
  const release = () => {card.style.transition='transform .22s ease, opacity .22s ease';card.style.transform='';card.style.opacity='';card.classList.remove('going-left','going-right');};
  card.addEventListener('pointerdown',e=> {
    if (e.button !== 0 || state.exportRunning) return;
    pointer=e.pointerId;originX=e.clientX;originY=e.clientY;dx=0;
    card.setPointerCapture(pointer); card.style.transition='none';
  });
  card.addEventListener('pointermove',e=> {
    if(pointer!==e.pointerId) return;
    dx=e.clientX-originX;
    if (Math.abs(e.clientY-originY) > Math.abs(dx)*2 && Math.abs(dx) < 15) return;
    card.style.transform=`translateX(${dx}px) rotate(${Math.max(-13,Math.min(13,dx/18))}deg)`;
    card.style.opacity=String(Math.max(.65,1-Math.abs(dx)/650));
    card.classList.toggle('going-left',dx < -50);card.classList.toggle('going-right',dx > 50);
  });
  card.addEventListener('pointerup',e=> {
    if(pointer!==e.pointerId) return;pointer=null;
    if(Math.abs(dx)>95) decide(dx<0?'keep':'reject');else release();
  });
  card.addEventListener('pointercancel',()=>{pointer=null;release();});
}
window.addEventListener('keydown',e => {
  if (state.page !== 'review' || state.loading || state.exportRunning) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
  const map = {'ArrowLeft':'keep','a':'keep','A':'keep','ArrowRight':'reject','d':'reject','D':'reject','ArrowDown':'later','s':'later','S':'later'};
  if (map[e.key]) {e.preventDefault();decide(map[e.key]);}
  if (e.key === 'z' || e.key === 'Z') {e.preventDefault();undo();}
  if (e.code === 'Space') {e.preventDefault();if(state.audioEnabled)toggleAudio();else activateAudio();}
});
async function boot() {
  render();
  try {
    await exchangeRedirect();
    const tokens=getTokens();
    // Los permisos nuevos necesitan autorización expresa: token antiguo no sirve para editar playlists públicas.
    if(tokens?.access_token && tokens.scope && !tokens.scope.split(' ').includes('playlist-modify-public')) {
      localStorage.removeItem(TOKEN_KEY);state.error='Hemos añadido nuevos permisos para actualizar playlists públicas. Vuelve a conectar Spotify una vez.';render();
    } else if(tokens?.access_token && state.clientId) await loadLibrary();
    else render();
  } catch(err) {setError(err);}
}
boot();
