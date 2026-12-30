const weekdays = [...'一二三四五六日'];

function dateKey(date) {
  const pad = value => String(value).padStart(2, '0');
  return [String(date.getFullYear()).padStart(4, '0'), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
}

function monthArrow(direction, disabled) {
  const label = direction < 0 ? '上个月' : '下个月';
  return `<button type="button" data-calendar-shift="${direction}" aria-label="${label}" title="${label}" ${disabled ? 'disabled' : ''}>
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="${direction < 0 ? 'M10 4l-4 4 4 4' : 'M6 4l4 4-4 4'}"/>
    </svg>
  </button>`;
}

export function calendarHtml({ month, anchor, unit, today, counts = {}, start = anchor, end = anchor }) {
  const first = new Date(month + '-01T12:00:00');
  const year = first.getFullYear();
  const monthIndex = first.getMonth();
  const offset = (first.getDay() + 6) % 7;
  const last = new Date(first);
  last.setMonth(monthIndex + 1, 0);
  const days = last.getDate();
  const length = Math.ceil((offset + days) / 7) * 7;
  const rangeLabel = { day: '选中日', week: '选中周', month: '选中月' }[unit];
  const cells = [];

  for (let i = 0; i < length; i++) {
    // Local noon avoids off-by-one dates across time zones and daylight saving changes.
    const date = new Date(first);
    date.setDate(i + 1 - offset);
    const key = dateKey(date);
    const future = key > today;
    const count = future ? 0 : Number(counts[key]) || 0;
    const selected = !future && key >= start && key <= end;
    const current = key === today;
    const classes = [
      date.getMonth() !== monthIndex && 'outside',
      selected && (unit === 'day' ? 'picked' : 'in-range'),
      selected && key === start && 'range-start',
      selected && (key === end || current) && 'range-end',
      count > 0 && 'has-activity',
    ].filter(Boolean).join(' ');
    const hint = future ? '尚未到来' : count ? `${count} 项任务有记录` : '暂无记录';
    const label = `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 周${weekdays[i % 7]}，${current ? '今天，' : ''}${hint}`;
    cells.push(`<button type="button" class="${classes}" data-calendar-date="${key}" aria-label="${label}"
      aria-pressed="${selected}" ${current ? 'aria-current="date"' : ''} ${future ? 'disabled' : ''}>
      <span>${date.getDate()}</span>
      <span class="cal-hover" aria-hidden="true">${key}　·　${hint}</span>
    </button>`);
  }

  return `<div class="cal-content" role="group" aria-label="需求进展日历">
    <div class="cal-heading">
      <strong aria-live="polite">${year} 年 ${monthIndex + 1} 月</strong>
      ${monthArrow(-1, month === '0001-01')}${monthArrow(1, month >= today.slice(0, 7))}
    </div>
    <div class="cal-labels" aria-hidden="true">${weekdays.map(d => `<span>${d}</span>`).join('')}</div>
    <div class="cal-days">
      ${cells.join('')}
      <div class="cal-hint">${{day:'点击日期查看当天进展',week:'点击日期查看所在周的进展',month:'点击日期选择整月，左右箭头切换月份'}[unit]}</div>
    </div>
    <div class="cal-legend" aria-hidden="true">
      <span class="cal-activity">有记录</span>
      <span class="cal-today">今天</span>
      <span class="cal-selected${unit === 'day' ? ' cal-one-day' : ''}">${rangeLabel}</span>
    </div>
  </div>`;
}
