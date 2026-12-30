// All marks are local so the workspace remains usable offline.
const paths = {
  board:'M3 4h18v16H3z M9 4v16 M15 4v16 M6 8v3 M12 8v6 M18 8v1',
  day:'M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16 M8 15h3',
  week:'M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16 M8 15h8',
  month:'M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16 M8 14h.3 M12 14h.3 M16 14h.3 M8 17h.3 M12 17h.3 M16 17h.3',
  list:'M4 5h1 M9 5h11 M4 12h1 M9 12h11 M4 19h1 M9 19h11',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0 M16 16l5 5',
  refresh:'M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5',
  sync:'M7 17H6a4.5 4.5 0 0 1-.4-9 6.5 6.5 0 0 1 12.6 1A4 4 0 0 1 18 17h-1 M12 11v10m-4-4 4 4 4-4',
  recap:'M11 3 9 10l-6 2 6 2 2 7 2-7 6-2-6-2z M19 2v5m-2.5-2.5h5',
  plus:'M5 12h14 M12 5v14',
  pin:'m14 3 7 7-2.5 1-5 5-.5 4-9-9 4-.5 5-5z M8 16l-5 5',
  active:'M12 3a9 9 0 1 0 9 9h-9z M16 3.8A9 9 0 0 1 20.2 8H16z',
  waiting:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',
  done:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M8 12l3 3 5-6',
  commit:'M7 12a5 5 0 1 1 10 0 5 5 0 1 1-10 0 M2 12h5 M17 12h5',
  repo:'M5 18V5q0-2 2-2h12v17H7a2 2 0 0 1 0-4h12M9 7h5',
  branch:'M6 3v13 M6 16a2.5 2.5 0 1 0 .01 0 M18 8a2.5 2.5 0 1 0-.01 0 M18 8c0 8-12 3-12 8',
  copy:'M9 9h12v12H9z M15 6V3H3v12h3',
  folder:'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v10H3z M3 11h18',
  note:'M12 5H4v15h15v-8 M10 14l1-4 8-8 3 3-8 8z',
  trash:'M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7m4-7v7',
  filter:'M3 6h18 M6 12h12 M9 18h6',
  settings:'M4 7h9 M17 7h3 M14 5v4 M4 17h3 M11 17h9 M8 15v4',
  arrow:'M6 9l6 6 6-6',
  mr:'M5 8a2.5 2.5 0 1 0-.01 0 M5 8v8 M5 16a2.5 2.5 0 1 0 .01 0 M19 16a2.5 2.5 0 1 0 .01 0 M19 16v-6q0-4-4-4h-4m3-3-3 3 3 3',
};
export function icon(name,size=16) {
  return `<svg class="glyph" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}

export function decorate() {
  for (const item of document.querySelectorAll('[data-icon]')) {
    item.insertAdjacentHTML('afterbegin',icon(item.dataset.icon,item.dataset.period!=null ? 18 : 16));
  }
  const today = new Date();
  document.getElementById('boardDate').textContent=today.toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'});
  const contours=Array.from({length:21},(_,i)=>
    `<path d="M-20 ${45+i*5} Q33 ${-6+i*4} 106 ${76+i*4} T238 ${28+i*7}"/>`).join('');
  document.getElementById('contours').innerHTML=contours;
}

// Daily totals follow the visible board, including the search and repository filters.
export function activityBars(commits,ids,key) {
  const today=new Date();
  const dates=Array.from({length:7},(_,i)=>key(new Date(today.getFullYear(),today.getMonth(),today.getDate()+i-6)));
  const counts=dates.map(date=>new Set(commits.filter(c=>ids.has(c.taskId) && key(new Date(c.date))===date).map(c=>c.hash||c)).size);
  const max=Math.max(...counts,1);
  return {today:counts[6],bars:counts.map((n,i)=>{
    const label=dates[i].slice(5)+' · '+n+' 次提交';
    return `<span role="img" aria-label="${label}" data-tip="${label}"><i style="height:${Math.round(3+27*n/max)}px"></i></span>`;
  }).join('')};
}
