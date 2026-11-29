import * as React from "react";
import { Download, Pause, Play } from "lucide-react";
import { Button } from "@/shared/ui/button";

function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

export function AudioPlayer({ url, label, filename }: { url: string; label: string; filename?: string }) {
  const media = React.useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = React.useState(false);
  const [duration, setDuration] = React.useState(0);
  const [position, setPosition] = React.useState(0);
  const [failed, setFailed] = React.useState(false);

  async function toggle() {
    const audio = media.current;
    if (!audio) return;
    if (!audio.paused) return audio.pause();
    try {
      setFailed(false);
      await audio.play();
    } catch {
      setFailed(true);
    }
  }

  return (
    <div className="flex w-60 max-w-full items-center gap-2.5 py-1">
      <audio ref={media} src={url} preload="metadata" aria-label={label}
        onDurationChange={({ currentTarget }) => setDuration(Number.isFinite(currentTarget.duration) ? currentTarget.duration : 0)}
        onTimeUpdate={({ currentTarget }) => setPosition(currentTarget.currentTime)}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
        onError={() => setFailed(true)} />
      <Button type="button" size="icon" className="size-9 shrink-0 rounded-full" onClick={() => void toggle()}
        aria-label={playing ? "Приостановить" : "Воспроизвести"}>
        {playing ? <Pause /> : <Play />}
      </Button>
      <div className="min-w-0 flex-1">
        <div className="relative rounded-sm focus-within:ring-2 focus-within:ring-ring">
          <div aria-hidden="true" className="flex h-6 items-center justify-between gap-0.5">
            {Array.from({ length: 28 }, (_, index) => (
              <span key={index} className="w-[3px] rounded-full"
                style={{
                  height: index % 4 === 0 ? "90%" : index % 2 === 0 ? "65%" : "40%",
                  background: duration && position / duration > index / 28 ? "var(--primary)" : "color-mix(in srgb, var(--primary) 40%, var(--border))",
                }} />
            ))}
          </div>
        <input type="range" aria-label="Позиция воспроизведения" aria-valuetext={clock(position)}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0" min={0} max={duration} step={0.1}
          value={Math.min(position, duration)} disabled={!duration}
          onChange={({ currentTarget }) => {
            if (media.current) media.current.currentTime = currentTarget.valueAsNumber;
            setPosition(currentTarget.valueAsNumber);
          }} />
        </div>
        <div className="flex justify-between gap-1 text-[11px] leading-4 text-muted-foreground">
          <span className="tabular-nums">{clock(playing || position ? position : duration)}</span>
          <span>{failed ? "Ошибка аудио" : label}</span>
        </div>
      </div>
      <a href={url} download={filename ?? true} aria-label="Скачать аудио" title="Скачать аудио"
        className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted">
        <Download className="size-4" />
      </a>
    </div>
  );
}
