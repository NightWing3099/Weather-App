import { fetchForecast, fetchSearch } from './open-meteo.js';
import {
  DEFAULT_UNITS, validateUnits, isLocation, temperature, windSpeed,
  precipitation, weatherCondition, dateLabel, hourLabel, groupHoursByDay,
} from './weather.js';

const $ = (id) => document.getElementById(id);
const DEFAULT_LOCATION = { name: 'Berlin', country: 'Germany', region: 'Berlin', latitude: 52.52, longitude: 13.41 };
const STORAGE_KEY = 'weather-now-v1';
let saved = {};
try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {}; } catch { /* Storage may be unavailable or corrupted. */ }
const state = {
  units: validateUnits(saved.units),
  location: isLocation(saved.location) ? saved.location : DEFAULT_LOCATION,
  forecast: null, hoursByDay: new Map(), selectedDay: '', results: [], activeResult: -1,
};
let forecastController;
let searchController;
let searchTimer;
let searchVersion = 0;
let lastSearch = '';
let pendingLocation = state.location;

function persist() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ units: state.units, location: state.location })); } catch { /* Browsing without storage still works. */ }
}

function announce(message) { $('announcements').textContent = message; }

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function weatherIcon(code, isDay = 1) {
  const condition = weatherCondition(code, isDay);
  const image = document.createElement('img');
  image.src = `assets/images/icon-${condition.icon}.${condition.icon === 'moon' ? 'svg' : 'webp'}`;
  image.alt = condition.label;
  image.width = 60;
  image.height = 60;
  return image;
}

async function requestJSON(path, controller, fetchFallback) {
  // Manual timeout: AbortSignal.any/AbortSignal.timeout are unavailable in older browsers.
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 15000);
  const forwardAbort = () => timeoutController.abort();
  controller.signal.addEventListener('abort', forwardAbort);
  const { signal } = timeoutController;
  try {
    try {
      return await backendJSON(path, signal);
    } catch (error) {
      // A 400 means the backend validated the request and rejected it, so the
      // public API would reject it the same way. Everything else (no backend on
      // a static host, an unreachable provider, a timeout) is retried straight
      // against Open-Meteo so the dashboard keeps working.
      if (error.status === 400 || controller.signal.aborted) throw error;
      return await fetchFallback(signal);
    }
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener('abort', forwardAbort);
  }
}

async function backendJSON(path, signal) {
  let response;
  try {
    response = await fetch(path, { signal, headers: { Accept: 'application/json' } });
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') throw error;
    throw new Error('The local weather API is unreachable.');
  }
  let body = null;
  try { body = await response.json(); } catch { /* Non-JSON, e.g. a static host's 404 page. */ }
  if (!response.ok) throw Object.assign(new Error((body && body.error) || 'The request failed. Please try again.'), { status: response.status });
  if (!body) throw new Error('The server returned an invalid response. Please try again.');
  return body;
}

function errorText(error) {
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'The request took too long. Please try again.';
  if (error instanceof TypeError) return 'We couldn’t connect to the server. Check your connection and try again.';
  return error.message || 'Something went wrong. Please try again.';
}

function renderUnits() {
  for (const input of $('units-menu').querySelectorAll('input')) input.checked = state.units[input.name] === input.value;
  const metric = Object.entries(DEFAULT_UNITS).every(([key, value]) => state.units[key] === value);
  $('system-toggle').textContent = `Switch to ${metric ? 'Imperial' : 'Metric'}`;
}

function setUnits(units) {
  state.units = validateUnits(units);
  persist();
  renderUnits();
  if (state.forecast) updateUnits();
  announce('Measurement units updated.');
}

function dailyLabel(day) {
  return `${dateLabel(day.date, { weekday: 'long' })}: ${weatherCondition(day.code).label}, high ${temperature(day.high, state.units.temperature)}, low ${temperature(day.low, state.units.temperature)}. Show hourly forecast.`;
}

function applyCurrentTemperature(current) {
  const value = temperature(current.temperature, state.units.temperature);
  $('current-temperature').textContent = value;
  $('current-temperature').setAttribute('aria-label', `${value} ${state.units.temperature === 'celsius' ? 'Celsius' : 'Fahrenheit'}`);
}

function forecastNote() {
  const { forecast, units } = state;
  const { current } = forecast;
  return `Local time in ${forecast.timezone.replaceAll('_', ' ')} · Updated ${hourLabel(current.time).replace(' ', `:${current.time.slice(14, 16)} `)} · Temperatures in °${units.temperature === 'celsius' ? 'C' : 'F'}`;
}

// Switching units only changes numbers: update the existing nodes in place instead
// of rebuilding 7 day cards and 24 hourly rows (and their images) from scratch.
function updateUnits() {
  const { forecast, units } = state;
  const { current, daily } = forecast;
  const unit = units.temperature;
  applyCurrentTemperature(current);
  $('feels-like').textContent = temperature(current.feelsLike, unit);
  $('wind').textContent = windSpeed(current.wind, units.wind);
  $('precipitation').textContent = precipitation(current.precipitation, units.precipitation);
  [...$('daily-forecast').children].forEach((card, index) => {
    const day = daily[index];
    if (!day) return;
    card.setAttribute('aria-label', dailyLabel(day));
    const temperatures = card.querySelector('.daily-temperatures');
    temperatures.firstElementChild.textContent = temperature(day.high, unit);
    temperatures.lastElementChild.textContent = temperature(day.low, unit);
  });
  const hours = state.hoursByDay.get(state.selectedDay) ?? [];
  [...$('hourly-forecast').children].forEach((row, index) => {
    const hour = hours[index];
    if (hour) row.querySelector('.hourly-temperature').textContent = temperature(hour.temperature, unit);
  });
  $('weather-note').textContent = forecastNote();
}

function renderDaily() {
  const fragment = document.createDocumentFragment();
  for (const day of state.forecast.daily) {
    const button = element('button', 'daily-card');
    button.type = 'button';
    button.dataset.date = day.date;
    button.setAttribute('aria-pressed', String(day.date === state.selectedDay));
    button.setAttribute('aria-label', dailyLabel(day));
    button.append(element('span', 'daily-day', dateLabel(day.date, { weekday: 'short' })), weatherIcon(day.code));
    const temperatures = element('span', 'daily-temperatures');
    temperatures.append(element('span', '', temperature(day.high, state.units.temperature)), element('span', 'daily-low', temperature(day.low, state.units.temperature)));
    button.append(temperatures);
    fragment.append(button);
  }
  $('daily-forecast').replaceChildren(fragment);
}

function renderHourly() {
  const list = $('hourly-forecast');
  const hours = state.hoursByDay.get(state.selectedDay) ?? [];
  const fragment = document.createDocumentFragment();
  for (const hour of hours) {
    const row = element('li', 'hourly-item');
    row.dataset.time = hour.time;
    row.append(weatherIcon(hour.code, hour.isDay), element('span', 'hourly-time', hourLabel(hour.time)), element('span', 'hourly-temperature', temperature(hour.temperature, state.units.temperature)));
    fragment.append(row);
  }
  list.replaceChildren(fragment);
  list.scrollTop = 0;
  const currentHour = state.forecast.current.time.slice(0, 13);
  const index = hours.findIndex((hour) => hour.time.slice(0, 13) === currentHour);
  // Show the current hour first while keeping earlier hours reachable by scrolling up.
  const row = list.children[Math.max(0, index)];
  list.scrollTop = row ? row.getBoundingClientRect().top - list.getBoundingClientRect().top : 0;
}

function renderForecast() {
  const { forecast, location } = state;
  const { current } = forecast;
  $('location-name').textContent = [location.name, location.country].filter(Boolean).join(', ');
  $('current-date').textContent = dateLabel(current.time);
  const icon = weatherIcon(current.code, current.isDay);
  $('current-icon').src = icon.src;
  $('current-icon').alt = icon.alt;
  applyCurrentTemperature(current);
  $('feels-like').textContent = temperature(current.feelsLike, state.units.temperature);
  $('humidity').textContent = Number.isFinite(current.humidity) ? `${Math.round(current.humidity)}%` : '—';
  $('wind').textContent = windSpeed(current.wind, state.units.wind);
  $('precipitation').textContent = precipitation(current.precipitation, state.units.precipitation);
  const options = forecast.daily.map((day) => {
    const option = element('option', '', dateLabel(day.date, { weekday: 'long' }));
    option.value = day.date;
    return option;
  });
  $('day-select').replaceChildren(...options);
  $('day-select').value = state.selectedDay;
  renderDaily();
  renderHourly();
  $('weather-note').textContent = forecastNote();
}

function selectDay(date) {
  if (!state.forecast?.daily.some((day) => day.date === date)) return;
  state.selectedDay = date;
  $('day-select').value = date;
  // Update the existing buttons instead of replacing the focused element.
  for (const button of $('daily-forecast').children) button.setAttribute('aria-pressed', String(button.dataset.date === date));
  renderHourly();
  announce(`Hourly forecast for ${dateLabel(date, { weekday: 'long' })}.`);
}

async function loadWeather(location) {
  forecastController?.abort();
  const controller = new AbortController();
  forecastController = controller;
  pendingLocation = location;
  closeSearch();
  $('intro').hidden = false;
  $('search-section').hidden = false;
  $('error-state').hidden = true;
  $('dashboard').hidden = true;
  $('weather-note').hidden = true;
  $('loading-state').hidden = false;
  state.forecast = null;
  announce(`Loading weather for ${location.name}.`);
  try {
    const forecast = await requestJSON(
      `api/weather?${new URLSearchParams({ latitude: location.latitude, longitude: location.longitude })}`,
      controller,
      (signal) => fetchForecast(location.latitude, location.longitude, { signal }),
    );
    if (controller.signal.aborted) return;
    state.forecast = forecast;
    state.hoursByDay = groupHoursByDay(forecast.hourly);
    state.location = location;
    state.selectedDay = forecast.daily[0].date;
    $('loading-state').hidden = true;
    $('dashboard').hidden = false;
    $('weather-note').hidden = false;
    renderForecast();
    persist();
    document.title = `${location.name} weather — Weather Now`;
    announce(`Weather loaded for ${location.name}. ${weatherCondition(forecast.current.code, forecast.current.isDay).label}, ${temperature(forecast.current.temperature, state.units.temperature)}.`);
  } catch (error) {
    if (controller.signal.aborted) return;
    state.forecast = null;
    $('loading-state').hidden = true;
    $('dashboard').hidden = true;
    $('weather-note').hidden = true;
    $('intro').hidden = true;
    $('search-section').hidden = true;
    $('error-message').textContent = errorText(error);
    $('error-state').hidden = false;
    $('error-title').focus();
    announce(`Weather unavailable. ${errorText(error)}`);
  }
}
function closeSearch() {
  clearTimeout(searchTimer);
  searchController?.abort();
  searchVersion++;
  $('search-dropdown').hidden = true;
  $('location-search').setAttribute('aria-expanded', 'false');
  $('location-search').removeAttribute('aria-activedescendant');
  state.activeResult = -1;
}

function searchFeedback(message, loading = false) {
  $('search-dropdown').hidden = false;
  $('search-feedback').hidden = false;
  $('search-feedback').textContent = message;
  $('search-feedback').classList.toggle('is-loading', loading);
  $('search-results').replaceChildren();
  $('location-search').setAttribute('aria-expanded', 'true');
  $('location-search').removeAttribute('aria-activedescendant');
  state.results = [];
  state.activeResult = -1;
  announce(message);
}

async function searchPlaces() {
  clearTimeout(searchTimer);
  searchController?.abort();
  const version = ++searchVersion;
  const query = $('location-search').value.trim();
  if (query.length < 2) {
    searchFeedback('Enter at least two characters to search for a place.');
    return;
  }
  const controller = new AbortController();
  searchController = controller;
  lastSearch = query;
  searchFeedback('Search in progress...', true);
  try {
    const data = await requestJSON(
      `api/locations?${new URLSearchParams({ q: query })}`,
      controller,
      (signal) => fetchSearch(query, { signal }),
    );
    if (controller.signal.aborted || version !== searchVersion) return;
    state.results = data.results.filter(isLocation);
    if (!state.results.length) {
      searchFeedback(`No places found for “${query}”. Try another city or postal code.`);
      return;
    }
    $('search-feedback').hidden = true;
    const items = state.results.map((place, index) => {
      const option = element('li', '', place.name);
      option.id = `place-${index}`;
      option.dataset.index = index;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.append(element('span', 'result-region', [...new Set([place.region, place.country].filter(Boolean))].join(', ')));
      return option;
    });
    $('search-results').replaceChildren(...items);
    announce(`${items.length} places found. Use arrow keys to choose a place.`);
  } catch (error) {
    if (controller.signal.aborted || version !== searchVersion) return;
    searchFeedback(`${errorText(error)} Press Search to retry.`);
  }
}

function highlightResult(index) {
  state.activeResult = index;
  for (const [i, option] of [...$('search-results').children].entries()) option.setAttribute('aria-selected', String(i === index));
  const option = $('search-results').children[index];
  if (option) {
    $('location-search').setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }
}

function chooseResult(index) {
  const place = state.results[index];
  if (!place) return;
  $('location-search').value = place.name;
  closeSearch();
  loadWeather(place);
}

$('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!$('search-dropdown').hidden && state.results.length) {
    chooseResult(Math.max(state.activeResult, 0));
    return;
  }
  $('location-search').focus();
  searchPlaces();
});
$('location-search').addEventListener('input', () => {
  closeSearch();
  state.results = [];
  if ($('location-search').value.trim().length >= 2) searchTimer = setTimeout(searchPlaces, 300);
});
$('location-search').addEventListener('focus', () => {
  if (state.results.length && $('location-search').value.trim() === lastSearch) {
    $('search-dropdown').hidden = false;
    $('location-search').setAttribute('aria-expanded', 'true');
  }
});
$('location-search').addEventListener('keydown', (event) => {
  const open = !$('search-dropdown').hidden;
  // Arrow keys reopen the list after Escape, but never for results from an older query.
  const navigable = state.results.length > 0 && (open || $('location-search').value.trim() === lastSearch);
  if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && navigable) {
    event.preventDefault();
    $('search-dropdown').hidden = false;
    $('location-search').setAttribute('aria-expanded', 'true');
    const next = event.key === 'ArrowDown' ? state.activeResult + 1 : state.activeResult < 0 ? state.results.length - 1 : state.activeResult - 1;
    highlightResult((next + state.results.length) % state.results.length);
  }
  if (event.key === 'Escape') { event.preventDefault(); closeSearch(); }
  if (event.key === 'Tab') closeSearch();
});
$('search-results').addEventListener('mousedown', (event) => event.preventDefault());
$('search-results').addEventListener('click', (event) => {
  const option = event.target.closest('[data-index]');
  if (option) chooseResult(Number(option.dataset.index));
});
$('day-select').addEventListener('change', (event) => selectDay(event.target.value));
$('daily-forecast').addEventListener('click', (event) => {
  const button = event.target.closest('[data-date]');
  if (button) selectDay(button.dataset.date);
});
$('units-menu').addEventListener('change', (event) => {
  if (event.target.matches('input[type="radio"]')) setUnits({ ...state.units, [event.target.name]: event.target.value });
});
$('system-toggle').addEventListener('click', () => {
  const metric = Object.entries(DEFAULT_UNITS).every(([key, value]) => state.units[key] === value);
  setUnits(metric ? { temperature: 'fahrenheit', wind: 'mph', precipitation: 'inch' } : DEFAULT_UNITS);
});
document.addEventListener('click', (event) => {
  if (!$('search-form').contains(event.target)) closeSearch();
  if (!$('units-menu').contains(event.target)) $('units-menu').open = false;
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && $('units-menu').open) {
    $('units-menu').open = false;
    $('units-menu').querySelector('summary').focus();
  }
});
$('retry-button').addEventListener('click', () => {
  $('main').focus();
  loadWeather(pendingLocation);
});
$('change-location').addEventListener('click', () => {
  $('error-state').hidden = true;
  $('intro').hidden = false;
  $('search-section').hidden = false;
  $('location-search').focus();
});

renderUnits();
loadWeather(state.location);
