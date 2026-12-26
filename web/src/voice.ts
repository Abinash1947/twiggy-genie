/** Browser speech: no keys, no server. Hidden where the browser has no support. */
const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
export const canListen = !!Recognition;

export function listen(lang: string, onText: (t: string) => void, onEnd: () => void) {
  const r = new Recognition();
  r.lang = lang;
  r.interimResults = false;
  r.onresult = (e: any) => onText(e.results[0][0].transcript);
  r.onend = onEnd;
  r.onerror = onEnd;
  r.start();
  return () => r.stop();
}
export function speak(text: string) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/₹/g, 'rupees '));
  u.lang = 'en-IN';
  speechSynthesis.speak(u);
}
