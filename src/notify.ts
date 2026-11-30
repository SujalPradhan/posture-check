import type { Settings } from './core/settings.ts';

let audio: AudioContext | null = null;

function beep() {
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = 660;
    g.gain.value = 0.05;
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + 0.18);
  } catch {
    /* audio unavailable */
  }
}

/** Shows a desktop notification when the page is not in front, and plays a soft tone if sounds are on. */
export function alertUser(message: string, s: Settings) {
  if (s.sounds) beep();
  if (s.notifications && 'Notification' in window && Notification.permission === 'granted' && (document.hidden || !document.hasFocus())) {
    try {
      new Notification('Posture check', { body: message, silent: true, tag: 'posture-check' });
    } catch {
      /* notifications unavailable */
    }
  }
}

export async function askNotificationPermission(): Promise<boolean> {
  if (!('Notification' in window)) return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  return (await Notification.requestPermission()) === 'granted';
}
