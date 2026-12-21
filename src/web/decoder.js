'use strict';
// A separate instance for every connection. Stale decoder callbacks never paint into a new session.
window.createStreamPlayer = function (canvas, mode, paint, fail) {
  const ctx = canvas.getContext('2d', { alpha: false });
  let video,
    audio,
    config,
    metadata,
    clock = 0,
    closed = false,
    started = false;
  const sound = mode === 'off' ? null : new AudioContext({ sampleRate: 48000 });
  const error = e => {
    if (!closed) fail(e.message || String(e));
  };
  if (sound) sound.resume().catch(error);
  function output(frame) {
    try {
      if (closed) return;
      if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
        canvas.width = frame.displayWidth;
        canvas.height = frame.displayHeight;
      }
      ctx.drawImage(frame, 0, 0);
      paint(metadata);
    } catch (e) {
      error(e);
    } finally {
      frame.close();
    }
  }
  function videoPacket(m) {
    let bytes = new Uint8Array(m.bytes);
    if (m.config) {
      config = bytes;
      return;
    }
    if (!video || (!started && !m.key)) return;
    if (video.decodeQueueSize > 30) throw new Error('Видеодекодер перегружен.');
    if (m.key && config && m.codec === 'h264') {
      // Android emits Annex B. WebCodecs needs the SPS and PPS on a key frame.
      const joined = new Uint8Array(config.length + bytes.length);
      joined.set(config);
      joined.set(bytes, config.length);
      bytes = joined;
    }
    video.decode(new EncodedVideoChunk({ type: m.key ? 'key' : 'delta', timestamp: m.pts, data: bytes }));
    started = true;
  }
  function play(buffer) {
    if (closed || clock > sound.currentTime + 0.35) return;
    const source = sound.createBufferSource();
    source.buffer = buffer;
    source.connect(sound.destination);
    if (clock < sound.currentTime) clock = sound.currentTime + 0.04;
    source.start(clock);
    clock += buffer.duration;
  }
  function decoded(data) {
    try {
      if (closed) return;
      const buffer = sound.createBuffer(data.numberOfChannels, data.numberOfFrames, data.sampleRate);
      for (let i = 0; i < data.numberOfChannels; i++)
        data.copyTo(buffer.getChannelData(i), { planeIndex: i, format: 'f32-planar' });
      play(buffer);
    } catch (e) {
      error(e);
    } finally {
      data.close();
    }
  }
  function audioPacket(m) {
    if (!sound) return;
    if (m.codec === 'raw') {
      if (m.config) return;
      if (m.bytes.byteLength % 4) throw new Error('Неверный размер PCM.');
      const pcm = new Int16Array(m.bytes);
      const buffer = sound.createBuffer(2, pcm.length / 2, 48000);
      for (let i = 0; i < 2; i++) {
        const channel = buffer.getChannelData(i);
        for (let j = 0; j < channel.length; j++) channel[j] = pcm[2 * j + i] / 32768;
      }
      play(buffer);
      return;
    }
    if (m.config || !audio) {
      if (!window.AudioDecoder) throw new Error('Нет декодера звука. Выберите RAW или отключите звук.');
      if (audio && audio.state !== 'closed') audio.close();
      audio = new AudioDecoder({ output: decoded, error });
      const params = { codec: m.codec === 'aac' ? 'mp4a.40.2' : 'opus', numberOfChannels: 2, sampleRate: 48000 };
      if (m.config && m.codec === 'aac') params.description = m.bytes;
      audio.configure(params);
      if (m.config) return;
    }
    if (audio.decodeQueueSize < 48)
      audio.decode(new EncodedAudioChunk({ type: 'key', timestamp: m.pts, data: m.bytes }));
  }
  return {
    async chooseVideo() {
      if (window.VideoDecoder) {
        for (const [id, codec] of [
          ['h264', 'avc1.42E01E'],
          ['vp8', 'vp8']
        ]) {
          const info = await VideoDecoder.isConfigSupported({ codec, optimizeForLatency: true }).catch(() => null);
          if (info?.supported) return id;
        }
      }
      throw new Error('В этой версии VS Code недоступны декодеры H.264 и VP8.');
    },
    receive(m) {
      if (closed) return;
      try {
        if (m.type === 'session') {
          if (video && video.state !== 'closed') video.close();
          config = undefined;
          started = false;
          metadata = m;
          video = new VideoDecoder({ output, error });
          video.configure({ codec: m.codec === 'vp8' ? 'vp8' : 'avc1.42E01E', optimizeForLatency: true });
        } else if (m.type === 'videoData') videoPacket(m);
        else if (m.type === 'audioData') audioPacket(m);
      } catch (e) {
        error(e);
      }
    },
    close() {
      closed = true;
      for (const d of [video, audio]) if (d && d.state !== 'closed') d.close();
      sound?.close().catch(() => {});
    }
  };
};
