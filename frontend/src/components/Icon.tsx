const paths = {
  wallet: "M20 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h15V8H5a2 2 0 0 1-2-2 M21 12h-4a2 2 0 0 0 0 4h4Z",
  right: "m9 6 6 6-6 6",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  up: "M6 18 18 6M6 6h12v12",
  calendar: "M3 6h18v15H3ZM3 10h18M8 3v5m8-5v5",
  trend: "m3 17 7-7 4 4 7-8m-6 0h6v6",
  total: "m2 7 10-5 10 5-10 5Zm0 5 10 5 10-5M2 17l10 5 10-5",
  vested: "M12 2a10 10 0 1 0 10 10H12ZM16 2v6h6a9 9 0 0 0-6-6Z",
  claimed: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM7 12l3 3 7-7",
  lock: "M5 10h14v11H5ZM8 10V7a4 4 0 1 1 8 0v3m-4 4v3",
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}
