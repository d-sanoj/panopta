import { getJSON } from "./net.js";
import { currentLocale } from "./i18n.js";
import { control } from "./controls.js";

const CALLS = "https://api.openai.com/v1/realtime/calls";
const GEMINI_LIVE = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained";

// Microphone → 16 kHz 16-bit PCM in 100 ms chunks, on the audio thread.
const CAPTURE = `class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.buffer = []; this.position = 0; }
  process(inputs) {
    const input = inputs[0][0];
    if (!input) return true;
    for (; this.position < input.length; this.position += this.ratio) this.buffer.push(input[Math.floor(this.position)]);
    this.position -= input.length;
    if (this.buffer.length >= 1600) {
      const pcm = new Int16Array(this.buffer.length);
      for (let i = 0; i < pcm.length; i++) pcm[i] = Math.max(-1, Math.min(1, this.buffer[i])) * 0x7fff;
      this.port.postMessage(pcm.buffer, [pcm.buffer]);
      this.buffer = [];
    }
    return true;
  }
}
registerProcessor("panopta-capture", Capture);`;

const toBase64 = (buffer) => {
  const bytes = new Uint8Array(buffer);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const SESSION_MS = 5 * 60_000;
// Tests may shorten the silence limit before the page loads; nothing in the app sets this.
const IDLE_MS = Number(globalThis.__panoptaVoiceIdleMs) > 0 ? Number(globalThis.__panoptaVoiceIdleMs) : 90_000;

export function createRealtimeVoice({ api, bar, output, tools, context, beforeStart }) {
  const button = control("assistant.realtime", document.createElement("button"));
  button.className = "button";
  button.type = "button";
  button.textContent = "Start realtime voice";
  button.hidden = true;
  bar.append(button);
  const audio = document.createElement("audio");
  audio.autoplay = true;
  audio.controls = true;
  audio.hidden = true;
  bar.append(audio);
  let active = null;
  let providers = [];

  getJSON(`${api}/assistant/realtime`).then((data) => {
    providers = data.providers ?? (data.available ? ["openai"] : []);
    button.hidden = !providers.length;
  }).catch(() => {});

  function stop(message = "Realtime voice stopped.") {
    const session = active;
    if (!session) return;
    active = null;
    clearTimeout(session.timer);
    clearTimeout(session.idle);
    session.abort.abort();
    session.stream?.getTracks().forEach((track) => track.stop());
    session.channel?.close();
    session.peer?.close();
    try { session.socket?.close(); } catch { /* already closed */ }
    session.capture?.disconnect();
    session.audioIn?.close().catch(() => {});
    for (const source of session.playing ?? []) { try { source.stop(); } catch { /* ended */ } }
    session.audioOut?.close().catch(() => {});
    audio.pause();
    audio.srcObject = null;
    audio.hidden = true;
    button.textContent = "Start realtime voice";
    button.setAttribute("aria-pressed", "false");
    output.textContent = message;
  }

  function send(session, event) {
    if (active === session && session.channel?.readyState === "open") {
      session.channel.send(JSON.stringify(event));
    }
  }

  async function completeTools(session, response) {
    if (active !== session || response.status === "cancelled") return;
    const calls = (response.output ?? []).filter((item) => item.type === "function_call" && item.call_id && !session.called.has(item.call_id));
    for (const call of calls) {
      if (active !== session) return;
      session.called.add(call.call_id);
      let result;
      try {
        const args = JSON.parse(call.arguments || "{}");
        if (call.name === "read_map_state") result = context();
        else if (Object.hasOwn(tools, call.name)) {
          const note = await tools[call.name](args, session.transcript);
          result = { ok: true, note: note ?? "The map action completed." };
        } else result = { ok: false, message: "This map action is unavailable." };
      } catch (error) {
        result = { ok: false, message: error.message };
      }
      send(session, { type: "conversation.item.create", item: {
        type: "function_call_output", call_id: call.call_id, output: JSON.stringify(result),
      } });
    }
    if (calls.length) send(session, { type: "response.create", response: { tool_choice: "none" } });
  }

  // A session nobody speaks in still costs money, so it hangs up after IDLE_MS of silence both ways.
  function heard(session) {
    clearTimeout(session.idle);
    session.idle = setTimeout(() => { if (active === session) stop(`Voice ended after ${IDLE_MS / 1000} seconds of silence, to save cost.`); }, IDLE_MS);
  }

  function onMessage(session, message) {
    let event;
    try { event = JSON.parse(message.data); } catch { return; }
    if (active !== session || !event) return;
    if (/speech_started|transcript|response\.(created|done)/.test(String(event.type))) heard(session);
    if (event.type === "input_audio_buffer.speech_started") {
      session.caption = "";
      session.transcript = "";
      output.textContent = "Listening…";
    } else if (event.type === "conversation.item.input_audio_transcription.completed") {
      session.transcript = String(event.transcript ?? "");
    } else if (event.type === "response.output_audio_transcript.delta") {
      session.caption = (session.caption + String(event.delta ?? "")).slice(-1200);
      output.textContent = session.caption;
    } else if (event.type === "response.done" && event.response) {
      // Keep map changes in the same order as the model's calls.
      session.actions = session.actions.then(() => completeTools(session, event.response)).catch(() => {});
    } else if (event.type === "error") {
      output.textContent = "Realtime voice could not complete that turn.";
    }
  }

  // --- Gemini Live (a WebSocket with a single-use token; audio as base64 PCM) --------------------
  async function runGeminiTools(session, calls) {
    const responses = [];
    for (const call of calls) {
      if (active !== session) return;
      let result;
      try {
        if (call.name === "read_map_state") result = context();
        else if (Object.hasOwn(tools, call.name)) result = { ok: true, note: (await tools[call.name](call.args ?? {}, session.transcript)) ?? "The map action completed." };
        else result = { ok: false, message: "This map action is unavailable." };
      } catch (error) {
        result = { ok: false, message: error.message };
      }
      responses.push({ id: call.id, name: call.name, response: { result } });
    }
    if (active === session && session.socket?.readyState === WebSocket.OPEN) {
      session.socket.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
    }
  }

  function play(session, base64) {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const pcm = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
    const context24 = session.audioOut;
    const buffer = context24.createBuffer(1, pcm.length, 24000);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i] / 0x8000;
    const source = context24.createBufferSource();
    source.buffer = buffer;
    source.connect(context24.destination);
    // Chunks play back to back; a short lead absorbs network jitter.
    session.playAt = Math.max(session.playAt ?? 0, context24.currentTime + 0.05);
    source.start(session.playAt);
    session.playAt += buffer.duration;
    session.playing.add(source);
    source.onended = () => session.playing.delete(source);
  }

  async function onGemini(session, raw) {
    const text = typeof raw === "string" ? raw : await raw.text();
    let message;
    try { message = JSON.parse(text); } catch { return; }
    if (active !== session) return;
    if (message.setupComplete) {
      clearTimeout(session.timer);
      output.textContent = "Live voice connected. Speak to the globe.";
      heard(session);
      session.timer = setTimeout(() => stop("The ten-minute voice session ended."), 10 * 60_000);
      return;
    }
    if (message.toolCall || message.serverContent?.inputTranscription || message.serverContent?.outputTranscription) heard(session);
    if (message.toolCall?.functionCalls?.length) {
      session.actions = session.actions.then(() => runGeminiTools(session, message.toolCall.functionCalls)).catch(() => {});
    }
    const content = message.serverContent;
    if (content) {
      if (content.interrupted) {
        // The user spoke over the reply: drop what is still queued.
        for (const source of session.playing) { try { source.stop(); } catch { /* ended */ } }
        session.playing.clear();
        session.playAt = 0;
      }
      for (const part of content.modelTurn?.parts ?? []) if (part.inlineData?.data) play(session, part.inlineData.data);
      if (content.inputTranscription?.text) {
        if (session.replying) { session.transcript = ""; session.replying = false; }
        session.transcript = (session.transcript + content.inputTranscription.text).slice(-600);
        output.textContent = session.transcript;
      }
      if (content.outputTranscription?.text) {
        if (!session.replying) { session.caption = ""; session.replying = true; }
        session.caption = (session.caption + content.outputTranscription.text).slice(-1200);
        output.textContent = session.caption;
      }
      if (content.turnComplete) session.replying = false;
    }
    if (message.goAway) output.textContent = "The voice session is about to end.";
  }

  async function startGemini(session) {
    const signal = AbortSignal.any([session.abort.signal, AbortSignal.timeout(25000)]);
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    if (active !== session) { stream.getTracks().forEach((track) => track.stop()); return; }
    session.stream = stream;
    session.playing = new Set();
    session.audioOut = new AudioContext();
    session.audioIn = new AudioContext();
    const worklet = URL.createObjectURL(new Blob([CAPTURE], { type: "text/javascript" }));
    await session.audioIn.audioWorklet.addModule(worklet);
    URL.revokeObjectURL(worklet);
    const { token, setup } = await getJSON(`${api}/assistant/realtime/gemini`, {
      method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ locale: currentLocale() }) });
    if (active !== session) return;
    const socket = new WebSocket(`${GEMINI_LIVE}?access_token=${encodeURIComponent(token)}`);
    session.socket = socket;
    session.timer = setTimeout(() => stop("Live voice did not finish connecting."), 12000);
    socket.addEventListener("open", () => socket.send(JSON.stringify({ setup })));
    socket.addEventListener("message", (event) => onGemini(session, event.data));
    socket.addEventListener("close", (event) => {
      if (active === session) stop(event.code === 1000 ? "The live voice session closed." : `The live voice session ended (${event.reason || event.code}).`);
    });
    const source = session.audioIn.createMediaStreamSource(stream);
    session.capture = new AudioWorkletNode(session.audioIn, "panopta-capture");
    session.capture.port.onmessage = ({ data }) => {
      if (active === session && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ realtimeInput: { audio: { data: toBase64(data), mimeType: "audio/pcm;rate=16000" } } }));
      }
    };
    source.connect(session.capture);
  }

  async function start() {
    if (providers[0] === "gemini") {
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode || !window.WebSocket) {
        output.textContent = "This browser cannot open a realtime microphone session.";
        return;
      }
      beforeStart();
      const session = { abort: new AbortController(), called: new Set(), caption: "", transcript: "", actions: Promise.resolve() };
      active = session;
      button.textContent = "Stop realtime voice";
      button.setAttribute("aria-pressed", "true");
      output.textContent = "Connecting microphone…";
      try { await startGemini(session); } catch (error) {
        if (active === session) stop(error.name === "NotAllowedError" ? "Microphone permission was declined." : error.message);
      }
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
      output.textContent = "This browser cannot open a realtime microphone session.";
      return;
    }
    beforeStart();
    const session = { abort: new AbortController(), called: new Set(), caption: "", transcript: "", actions: Promise.resolve() };
    active = session;
    button.textContent = "Stop realtime voice";
    button.setAttribute("aria-pressed", "true");
    output.textContent = "Connecting microphone…";
    const signal = AbortSignal.any([session.abort.signal, AbortSignal.timeout(25000)]);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
      if (active !== session) { stream.getTracks().forEach((track) => track.stop()); return; }
      session.stream = stream;
      const peer = new RTCPeerConnection();
      session.peer = peer;
      peer.addEventListener("track", (event) => {
        if (active !== session) return;
        audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
        audio.play().catch(() => { if (active === session) audio.hidden = false; });
      });
      peer.addEventListener("connectionstatechange", () => {
        if (active === session && ["failed", "closed"].includes(peer.connectionState)) {
          stop("The realtime voice connection ended.");
        }
      });
      for (const track of stream.getAudioTracks()) peer.addTrack(track, stream);
      const channel = peer.createDataChannel("oai-events");
      session.channel = channel;
      channel.addEventListener("open", () => {
        if (active !== session) return;
        clearTimeout(session.timer);
        output.textContent = "Realtime voice connected. Speak to the globe.";
        session.timer = setTimeout(() => stop("The five-minute voice session ended."), SESSION_MS);
        heard(session);
      });
      channel.addEventListener("message", (event) => onMessage(session, event));
      channel.addEventListener("close", () => { if (active === session) stop("The realtime voice session closed."); });
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      const { secret } = await getJSON(`${api}/assistant/realtime`, { method: "POST", signal });
      const response = await fetch(CALLS, {
        method: "POST", body: offer.sdp, signal,
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/sdp" },
      });
      if (!response.ok) throw new Error("OpenAI could not connect realtime voice.");
      const sdp = await response.text();
      if (active !== session) return;
      session.timer = setTimeout(() => stop("Realtime voice did not finish connecting."), 12000);
      await peer.setRemoteDescription({ type: "answer", sdp });
    } catch (error) {
      if (active === session) stop(error.name === "NotAllowedError" ? "Microphone permission was declined." : error.message);
    }
  }

  button.addEventListener("click", () => (active ? stop() : start()));
  window.addEventListener("pagehide", () => stop());
  /** Type into a live Gemini session (the same conversation as speech). False when none is open. */
  function sendText(text) {
    const session = active;
    if (!session?.socket || session.socket.readyState !== WebSocket.OPEN || !text.trim()) return false;
    session.transcript = text;
    session.socket.send(JSON.stringify({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } }));
    output.textContent = "…";
    return true;
  }

  return { stop, sendText, get active() { return Boolean(active); }, get provider() { return active ? (active.socket ? "gemini" : "openai") : null; } };
}
