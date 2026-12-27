const paths = {
  eye: "M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  hidden: "M3 3l18 18M9 5.5 12 5c7 0 10 7 10 7a17 17 0 0 1-3 4M5 8a19 19 0 0 0-3 4s3 7 10 7l4-.7",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  add: "M12 5v14M5 12h14",
  close: "M6 6l12 12M6 18 18 6",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5",
  external: "M6 18 18 6M7 6h11v11",
  exit: "M10 3H4v18h6M9 12h12m-5-5 5 5-5 5",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  copy: "M9 9h11v12H9zM15 5V3H4v12h1",
  check: "M4 12l5 5L20 6",
  display: "M2 4h20v13H2zM8 21h8m-4-4v4",
  refresh: "M20 4v6h-6M4 20v-6h6M4.5 9a8 8 0 0 1 14-2L20 10M4 14l1.5 3a8 8 0 0 0 14-2",
};
export function Icon({name}:{name:keyof typeof paths}) {
  return <svg viewBox="0 0 24 24" fill="none" width="19" height="19" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}
export function Brand() {
  return <div className="brand"><img src="/icon.svg" width="38" height="38" alt=""/>T3 Manager</div>;
}
