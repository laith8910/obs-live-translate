const el = id => document.getElementById(id);
let active;
function finish(run, message) {
  if (active !== run) return;
  active = null;
  run.abort.abort();
  clearInterval(run.timer);
  clearTimeout(run.deadline);
  run.pc?.close();
  run.stream?.getTracks().forEach(track => track.stop());
  run.context?.close().catch(()=>{});
  el('start').disabled = false;
  el('stop').disabled = true;
  el('status').textContent = message;
}
el('stop').onclick = () => active && finish(active, 'Stopped');
window.addEventListener('pagehide', () => active && finish(active, 'Stopped'));
el('start').onclick = async () => {
  const run = {abort:new AbortController()};
  active = run;
  el('start').disabled = true;
  el('stop').disabled = false;
  el('captions').textContent = '';
  el('latency').textContent = 'First audible input → first English text: —';
  el('status').textContent = 'Waiting for tab selection…';
  try {
    run.context = new AudioContext();
    const capture = await navigator.mediaDevices.getDisplayMedia({
      video:{displaySurface:'browser'}, audio:{suppressLocalAudioPlayback:false}, selfBrowserSurface:'exclude'
    });
    if (active !== run) { capture.getTracks().forEach(t=>t.stop()); return; }
    run.stream = capture;
    const [track] = capture.getAudioTracks();
    if (!track || capture.getVideoTracks()[0]?.getSettings().displaySurface !== 'browser')
      throw new Error('Choose a Chrome tab with Share tab audio enabled.');
    capture.getTracks().forEach(t => t.onended = () => finish(run, 'Tab sharing ended'));
    el('status').textContent = 'Connecting to OpenAI…';
    run.deadline = setTimeout(()=>finish(run,'Connection timed out. Try again.'),30000);
    const signal = run.abort.signal;
    const token = await fetch('/session',{method:'POST',signal});
    if (!token.ok) throw new Error(await token.text());
    const {value} = await token.json();
    if (active !== run) return;
    const pc = run.pc = new RTCPeerConnection();
    pc.addTrack(track, new MediaStream([track]));
    const events = pc.createDataChannel('oai-events');
    const analyser = run.context.createAnalyser();
    run.context.createMediaStreamSource(new MediaStream([track])).connect(analyser);
    await run.context.resume();
    const samples = new Float32Array(analyser.fftSize);
    events.onopen = () => {
      clearTimeout(run.deadline);
      el('status').textContent = 'Connected · Play the source tab now';
      run.timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        if (samples.some(x=>Math.abs(x)>0.012)) {
          run.onset = performance.now();
          clearInterval(run.timer);
        }
      },25);
    };
    events.onmessage = ({data}) => {
      if (active !== run) return;
      const e = JSON.parse(data);
      if (e.type === 'error') return finish(run, e.error?.message || 'Translation session error');
      if (e.type !== 'session.output_transcript.delta' || !e.delta) return;
      if (!el('captions').textContent && run.onset !== undefined)
        el('latency').textContent = 'First audible input → first English text: ' + ((performance.now()-run.onset)/1000).toFixed(2) + ' s';
      el('captions').append(e.delta);
    };
    events.onclose = () => finish(run, 'Session closed');
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') finish(run,'Connection failed');
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const response = await fetch('https://api.openai.com/v1/realtime/translations/calls',{
      method:'POST',headers:{Authorization:'Bearer '+value,'Content-Type':'application/sdp'},body:offer.sdp,signal
    });
    if (!response.ok) throw new Error('OpenAI connection failed (HTTP ' + response.status + ').');
    await pc.setRemoteDescription({type:'answer',sdp:await response.text()});
  } catch (err) { finish(run,err.name === 'NotAllowedError' ? 'Tab sharing cancelled or denied.' : err.message); }
};
