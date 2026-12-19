const replied = (engine, Utterance, now = Date.now, offline) => {
  let current,
    watchdog,
    until = 0;
  function stop() {
    if (!current) return;
    clearTimeout(watchdog);
    const request = current;
    current = undefined;
    until = now() + 200;
    if (request.offline) request.dispose?.();
    else engine.cancel();
  }
  function speak(text, language) {
    const plain =
      typeof text === "string"
        ? text
            .replace(/```[\s\S]*?```/g, " ")
            .replace(/\bhttps?:\/\/\S+/g, " ")
            .replace(/[*#_`]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 600)
        : "";
    if (!plain) return false;
    if (offline && (!language || /^en(?:-|$)/i.test(language))) {
      stop();
      const request = (current = { offline: true });
      const finish = () => {
        if (current !== request) return;
        clearTimeout(watchdog);
        current = undefined;
        until = now() + 200;
      };
      const fallback = () => {
        if (current !== request) return;
        finish();
        systemSpeak(plain, language);
      };
      watchdog = setTimeout(stop, 45000);
      watchdog.unref?.();
      Promise.resolve()
        .then(() => offline.synthesize(plain))
        .then((bytes) => {
          if (current !== request) return;
          if (!bytes?.byteLength) return fallback();
          request.dispose = offline.play(bytes, finish);
        })
        .catch(fallback);
      return true;
    }
    return systemSpeak(plain, language);
  }
  function systemSpeak(plain, language) {
    if (!engine || !Utterance) return false;
    const voices = engine.getVoices().filter((v) => v.localService);
    const lang = language?.toLowerCase();
    const exact = lang && voices.find((v) => v.lang.toLowerCase() === lang);
    const same =
      lang &&
      voices.find(
        (v) => v.lang.toLowerCase().split("-")[0] === lang.split("-")[0],
      );
    const voice =
      exact || same || (!lang && (voices.find((v) => v.default) || voices[0]));
    if (!voice) return false;
    stop();
    const request = new Utterance(plain);
    request.voice = voice;
    request.lang = voice.lang;
    current = request;
    const finish = () => {
      if (current !== request) return;
      clearTimeout(watchdog);
      current = undefined;
      until = now() + 200;
    };
    request.onend = request.onerror = finish;
    watchdog = setTimeout(stop, 45000);
    watchdog.unref?.();
    try {
      engine.speak(request);
    } catch {
      finish();
      return false;
    }
    return true;
  }
  return { speak, stop, blocksMic: () => !!current || now() < until };
};
if (typeof module !== "undefined") module.exports = replied;
