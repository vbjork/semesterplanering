const COLORS = [
  { bg: '#6BA5C9', default: 'Semester' },
  { bg: '#6f8fe8', default: 'Föräldraledig' },
  { bg: '#e39a4a', default: 'VAB' },
  { bg: '#e2c04a', default: 'Tjänstledig' },
  { bg: '#e07aa0', default: 'Sjuk' },
  { bg: '#3eb8b0', default: 'Utbildning' },
  { bg: '#d9a15a', default: 'Kompledigt' },
  { bg: '#b97ad6', default: 'Permission' },
  { bg: '#e06a6a', default: 'Annat 1' },
  { bg: '#8b97a8', default: 'Annat 2' },
];

const DAY_NAMES = ['M', 'T', 'O', 'T', 'F', 'L', 'S'];

const params = new URLSearchParams(window.location.search);
const token = params.get('token');
const now = new Date();
const calendarYear = now.getFullYear();
// Match the admin view's available years. Unchanged token-only links default
// to the ISO week-year, so a week spanning New Year stays together.
const availableYears = [-1, 0, 1, 2].map(offset => calendarYear + offset);
const selectedYear = availableYears.find(year => String(year) === params.get('year')) ?? isoWeekYear(now);

let employee = null;
let schedule = {};
let requests = {};
let leaveTypes = {};
let period = null;
let selected = new Set();
let requestAction = null;

const reqGrid = document.getElementById('req-grid');
const reqError = document.getElementById('req-error');
const reqStatus = document.getElementById('req-status');
const reqYear = document.getElementById('req-year');
const reqYearShow = document.getElementById('req-year-show');

function updateYearPicker() {
  reqYear.disabled = Boolean(requestAction);
  reqYearShow.disabled = Boolean(requestAction) || reqYear.value === String(selectedYear);
}

function setRequestAction(action) {
  requestAction = action;
  updateYearPicker();
  updateSubmitBar();
}

function initYearPicker() {
  for (const year of availableYears) {
    const option = document.createElement('option');
    option.value = year;
    option.textContent = year;
    reqYear.appendChild(option);
  }
  reqYear.value = String(selectedYear);
  const heading = document.getElementById('req-period-heading');
  heading.textContent = 'Semesterperiod ' + selectedYear;
  heading.hidden = false;
  updateYearPicker();
}

async function changeRequestYear(event) {
  event.preventDefault();
  const nextYear = reqYear.value;
  if (requestAction || nextYear === String(selectedYear)
      || !availableYears.some(year => String(year) === nextYear)) return;

  if (selected.size > 0) {
    setRequestAction('year');
    try {
      const confirmed = await askConfirm('Byta år? Dina markerade dagar har inte skickats och försvinner om du byter år.');
      if (!confirmed) {
        reqYear.value = String(selectedYear);
        return;
      }
    } finally {
      setRequestAction(null);
    }
  }

  // Load a fresh page for this year so no selection or request state can carry over.
  const url = new URL(window.location.href);
  url.searchParams.set('year', nextYear);
  window.location.assign(url.href);
}

function getLeaveTypeName(index) {
  return leaveTypes[index] || COLORS[index].default;
}

function showError(msg) {
  document.querySelector('.req-header').style.display = 'none';
  document.querySelector('.req-body').style.display = 'none';
  document.getElementById('req-submit-bar').style.display = 'none';
  reqError.style.display = 'block';
  reqError.textContent = msg;
}

function showStatus(msg, type) {
  reqStatus.textContent = msg;
  reqStatus.className = 'req-status ' + type;
  setTimeout(() => { reqStatus.className = 'req-status'; }, 3000);
}

async function init() {
  if (!token) { showError('Ogiltig länk — ingen token angiven.'); return; }

  const { data: emp } = await db.rpc('get_employee_by_token', { p_token: token });
  if (!emp || emp.length === 0) { showError('Ogiltig länk — anställd hittades inte.'); return; }
  employee = emp[0];
  document.getElementById('req-emp-name').textContent = employee.name;

  const { data: lt } = await db.rpc('get_leave_types_by_token', { p_token: token });
  if (lt) lt.forEach(l => { leaveTypes[l.color_index] = l.name; });

  await loadData();
  renderGrid();
  initYearPicker();
}

async function loadData() {
  const { data: sched } = await db.rpc('get_employee_schedule', { p_token: token, p_year: selectedYear });
  schedule = {};
  if (sched) sched.forEach(s => { schedule[s.week_number + '_' + s.day_number] = s.category; });

  const { data: reqs } = await db.rpc('get_employee_requests', { p_token: token, p_year: selectedYear });
  requests = {};
  if (reqs) reqs.forEach(r => { requests[r.week_number + '_' + r.day_number] = r.status; });

  const { data: periodRows } = await db.rpc('get_vacation_period_by_token', { p_token: token, p_year: selectedYear });
  period = (periodRows && periodRows[0]) || null;

  for (const key of [...selected]) {
    if (schedule[key] !== undefined || requests[key]) selected.delete(key);
  }
}

function dayKey(week, day) {
  return week + '_' + day;
}

function updateSubmitBar() {
  const bar = document.getElementById('req-submit-bar');
  const btn = document.getElementById('req-submit-btn');
  const count = document.getElementById('req-submit-count');
  if (!period) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const n = selected.size;
  btn.disabled = n === 0 || Boolean(requestAction);
  btn.textContent = requestAction === 'submit' ? 'Skickar…' : 'Skicka ansökan';
  count.textContent = n === 0 ? 'Inga dagar valda' : (n === 1 ? '1 dag vald' : n + ' dagar valda');
}

function toggleDay(week, day) {
  if (requestAction) return;
  const key = dayKey(week, day);
  if (selected.has(key)) selected.delete(key);
  else selected.add(key);
  renderGrid();
}

function renderGrid() {
  reqGrid.innerHTML = '';

  if (!period) {
    const empty = document.createElement('p');
    empty.className = 'req-msg';
    empty.textContent = 'Ingen semesterperiod har ställts in för ' + selectedYear + ' ännu.';
    reqGrid.appendChild(empty);
    updateSubmitBar();
    return;
  }

  const weeks = [];
  for (let w = period.start_week; w <= period.end_week; w++) weeks.push(w);

  const list = document.createElement('div');
  list.className = 'req-weeks';

  weeks.forEach(w => {
    const section = document.createElement('section');
    section.className = 'req-week';

    const head = document.createElement('div');
    head.className = 'req-week-head';
    const weekName = document.createElement('span');
    weekName.textContent = 'Vecka ' + w;
    const weekDates = document.createElement('span');
    weekDates.className = 'req-week-dates';
    weekDates.textContent = weekRangeLabel(selectedYear, w);
    head.appendChild(weekName);
    head.appendChild(weekDates);
    section.appendChild(head);

    const days = document.createElement('div');
    days.className = 'req-days';

    for (let d = 1; d <= 7; d++) {
      const key = dayKey(w, d);
      const info = dayColumnInfo(selectedYear, w, d);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'req-day';
      if (d >= 6) btn.classList.add('weekend');
      if (info.redName) btn.classList.add('red-day');
      if (isCalendarToday(info.date)) btn.classList.add('is-today');

      const nameEl = document.createElement('span');
      nameEl.className = 'req-day-name';
      nameEl.textContent = DAY_NAMES[d - 1];
      const numEl = document.createElement('span');
      numEl.className = 'req-day-num';
      numEl.textContent = info.dateLabel;
      btn.appendChild(nameEl);
      btn.appendChild(numEl);

      const lockedApproved = schedule[key] !== undefined || requests[key] === 'approved';
      if (lockedApproved) {
        const category = schedule[key] !== undefined ? schedule[key] : 0;
        btn.classList.add('approved');
        btn.style.background = COLORS[category].bg;
        btn.disabled = true;
        btn.title = getLeaveTypeName(category) + ' (godkänd)';
      } else if (requests[key] === 'pending') {
        btn.classList.add('pending');
        btn.title = 'Din ansökan väntar — tryck för att ta bort';
        btn.addEventListener('click', () => cancelRequest(w, d));
      } else if (selected.has(key)) {
        btn.classList.add('selected');
        btn.setAttribute('aria-pressed', 'true');
        btn.title = info.redName ? info.title + ' — vald' : 'Vald, inte skickad';
        btn.addEventListener('click', () => toggleDay(w, d));
      } else {
        btn.setAttribute('aria-pressed', 'false');
        btn.title = info.redName ? info.title : 'Markera dag';
        btn.addEventListener('click', () => toggleDay(w, d));
      }

      days.appendChild(btn);
    }

    section.appendChild(days);
    list.appendChild(section);
  });

  reqGrid.appendChild(list);
  updateSubmitBar();
}

async function submitSelected() {
  if (selected.size === 0 || requestAction) return;
  setRequestAction('submit');
  try {
    const days = [...selected];
    for (const key of days) {
      const [week, day] = key.split('_').map(Number);
      const { error } = await db.rpc('submit_vacation_request', {
        p_token: token, p_year: selectedYear, p_week: week, p_day: day, p_category: 0
      });
      if (error) {
        showStatus('Kunde inte skicka ansökan: ' + error.message, 'error');
        await loadData();
        renderGrid();
        return;
      }
      selected.delete(key);
    }
    const n = days.length;
    showStatus(n === 1 ? 'Ansökan skickad för 1 dag' : 'Ansökan skickad för ' + n + ' dagar', 'success');
    await loadData();
    renderGrid();
  } finally {
    setRequestAction(null);
  }
}

async function cancelRequest(week, day) {
  if (requestAction) return;
  setRequestAction('cancel');
  try {
    const when = 'vecka ' + week + ' ' + ['måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag', 'söndag'][day - 1];
    const ok = await askConfirm('Ta bort den skickade ansökan för ' + employee.name + ', ' + when + '?');
    if (!ok) return;
    const { error } = await db.rpc('cancel_vacation_request', {
      p_token: token, p_year: selectedYear, p_week: week, p_day: day
    });
    if (error) {
      showStatus('Kunde inte ta bort ansökan: ' + error.message, 'error');
      return;
    }
    delete requests[week + '_' + day];
    showStatus('Ansökan borttagen för V' + week + ' ' + DAY_NAMES[day - 1], 'success');
    await loadData();
    renderGrid();
  } finally {
    setRequestAction(null);
  }
}

document.getElementById('req-submit-btn').addEventListener('click', submitSelected);
document.getElementById('req-year-form').addEventListener('submit', changeRequestYear);
reqYear.addEventListener('change', updateYearPicker);

init();
