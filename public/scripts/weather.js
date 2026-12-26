export const DEFAULT_UNITS = Object.freeze({ temperature: 'celsius', wind: 'kmh', precipitation: 'mm' });

export function validateUnits(value) {
  return {
    temperature: value?.temperature === 'fahrenheit' ? 'fahrenheit' : 'celsius',
    wind: value?.wind === 'mph' ? 'mph' : 'kmh',
    precipitation: value?.precipitation === 'inch' ? 'inch' : 'mm',
  };
}

export function isLocation(value) {
  return !!value && typeof value.name === 'string' && value.name.trim().length > 0 && value.name.length <= 200 &&
    typeof value.country === 'string' && value.country.length <= 200 &&
    Number.isFinite(value.latitude) && Math.abs(value.latitude) <= 90 &&
    Number.isFinite(value.longitude) && Math.abs(value.longitude) <= 180;
}

export function temperature(value, unit = 'celsius') {
  if (!Number.isFinite(value)) return '—';
  const converted = unit === 'fahrenheit' ? value * 9 / 5 + 32 : value;
  return `${Math.round(converted) || 0}°`;
}

export function windSpeed(value, unit = 'kmh') {
  if (!Number.isFinite(value)) return '—';
  return `${Math.round(unit === 'mph' ? value / 1.609344 : value)} ${unit === 'mph' ? 'mph' : 'km/h'}`;
}

const MM_FORMAT = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const INCH_FORMAT = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

export function precipitation(value, unit = 'mm') {
  if (!Number.isFinite(value)) return '—';
  const amount = unit === 'inch' ? value / 25.4 : value;
  const formatted = (unit === 'inch' ? INCH_FORMAT : MM_FORMAT).format(amount || 0);
  return `${formatted} ${unit === 'inch' ? 'in' : 'mm'}`;
}

const CONDITIONS = new Map([
  [0, ['sunny', 'Clear sky']], [1, ['sunny', 'Mainly clear']],
  [2, ['partly-cloudy', 'Partly cloudy']], [3, ['overcast', 'Overcast']],
  [45, ['fog', 'Fog']], [48, ['fog', 'Freezing fog']],
  [51, ['drizzle', 'Light drizzle']], [53, ['drizzle', 'Drizzle']], [55, ['drizzle', 'Heavy drizzle']],
  [56, ['drizzle', 'Freezing drizzle']], [57, ['drizzle', 'Heavy freezing drizzle']],
  [61, ['rain', 'Light rain']], [63, ['rain', 'Rain']], [65, ['rain', 'Heavy rain']],
  [66, ['rain', 'Freezing rain']], [67, ['rain', 'Heavy freezing rain']],
  [71, ['snow', 'Light snow']], [73, ['snow', 'Snow']], [75, ['snow', 'Heavy snow']], [77, ['snow', 'Snow grains']],
  [80, ['rain', 'Light showers']], [81, ['rain', 'Showers']], [82, ['rain', 'Heavy showers']],
  [85, ['snow', 'Snow showers']], [86, ['snow', 'Heavy snow showers']],
  [95, ['storm', 'Thunderstorm']], [96, ['storm', 'Thunderstorm with hail']],
  [97, ['storm', 'Heavy thunderstorm']], [99, ['storm', 'Thunderstorm with heavy hail']],
]);

export function weatherCondition(code, isDay = 1) {
  if ((code === 0 || code === 1) && isDay === 0) return { icon: 'moon', label: code === 0 ? 'Clear night' : 'Mainly clear night' };
  const [icon, label] = CONDITIONS.get(code) ?? ['overcast', 'Conditions unavailable'];
  return { icon, label };
}

// Open-Meteo returns wall-clock strings in the requested location's timezone.
// Read their calendar components as UTC to avoid shifting them into the viewer's timezone.
// Formatters are cached: constructing an Intl.DateTimeFormat is ~50x slower than formatting.
const DEFAULT_DATE_OPTIONS = { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' };
const dateFormatters = new Map();

export function dateLabel(value, options = DEFAULT_DATE_OPTIONS) {
  const key = JSON.stringify(options);
  let formatter = dateFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' });
    dateFormatters.set(key, formatter);
  }
  return formatter.format(new Date(`${value.slice(0, 10)}T12:00:00Z`));
}

export function hourLabel(value) {
  const hour = Number(value.slice(11, 13));
  return `${hour % 12 || 12} ${hour >= 12 ? 'PM' : 'AM'}`;
}

export function hoursForDay(forecast, date) {
  return forecast.hourly.filter((hour) => hour.time.slice(0, 10) === date);
}

// Group once per forecast so switching days is a map lookup instead of filtering
// all 168 hourly entries on every render.
export function groupHoursByDay(hourly) {
  const days = new Map();
  for (const hour of hourly) {
    const date = hour.time.slice(0, 10);
    const list = days.get(date);
    if (list) list.push(hour);
    else days.set(date, [hour]);
  }
  return days;
}