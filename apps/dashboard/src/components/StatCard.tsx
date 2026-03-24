interface StatCardProps {
  title: string;
  value: string;
  note?: string;
}

export function StatCard({ title, value, note }: StatCardProps) {
  return (
    <div className="rounded-xl border border-panel2 bg-panel p-4">
      <div className="text-xs uppercase text-muted">{title}</div>
      <div className="mt-2 text-2xl font-semibold text-text">{value}</div>
      {note ? <div className="mt-2 text-xs text-muted">{note}</div> : null}
    </div>
  );
}
