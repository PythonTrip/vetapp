export function ContactAvatar({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/12 text-sm font-semibold text-primary">
      {Array.from(name.trim())[0]?.toLocaleUpperCase() || "?"}
    </span>
  );
}
