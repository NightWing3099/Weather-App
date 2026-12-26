import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_UNITS, validateUnits, isLocation, temperature, windSpeed,
  precipitation, weatherCondition, dateLabel, hourLabel, hoursForDay, groupHoursByDay,
} from '../public/scripts/weather.js';

test('validateUnits keeps valid selections and falls back per field', () => {
  assert.deepEqual(validateUnits({ temperature: 'fahrenheit', wind: 'mph', precipitation: 'inch' }),
    { temperature: 'fahrenheit', wind: 'mph', precipitation: 'inch' });
  assert.deepEqual(validateUnits({ temperature: 'kelvin', wind: 'knots', precipitation: 'gallons' }), DEFAULT_UNITS);
  assert.deepEqual(validateUnits(undefined), DEFAULT_UNITS);
  assert.deepEqual(validateUnits({ temperature: 'fahrenheit' }), { temperature: 'fahrenheit', wind: 'kmh', precipitation: 'mm' });
});

test('isLocation accepts complete places and rejects malformed ones', () => {
  assert.equal(isLocation({ name: 'Berlin', country: 'Germany', latitude: 52.52, longitude: 13.41 }), true);
  assert.equal(isLocation({ name: '  ', country: 'Germany', latitude: 52.52, longitude: 13.41 }), false);
  assert.equal(isLocation({ name: 'Berlin', country: 'Germany', latitude: 91, longitude: 0 }), false);
  assert.equal(isLocation({ name: 'Berlin', country: 'Germany', latitude: 0, longitude: -181 }), false);
  assert.equal(isLocation({ name: 'Berlin', latitude: 0, longitude: 0 }), false);
  assert.equal(isLocation(null), false);
});

test('temperature converts and rounds', () => {
  assert.equal(temperature(20), '20°');
  assert.equal(temperature(20, 'fahrenheit'), '68°');
  assert.equal(temperature(0, 'fahrenheit'), '32°');
  assert.equal(temperature(-40, 'fahrenheit'), '-40°');
  assert.equal(temperature(-0.4), '0°');
  assert.equal(temperature(Number.NaN), '—');
});

test('wind speed converts between km/h and mph', () => {
  assert.equal(windSpeed(14), '14 km/h');
  assert.equal(windSpeed(16.09344, 'mph'), '10 mph');
  assert.equal(windSpeed(0, 'mph'), '0 mph');
  assert.equal(windSpeed(undefined), '—');
});

test('precipitation converts between mm and inches', () => {
  assert.equal(precipitation(0), '0 mm');
  assert.equal(precipitation(-0), '0 mm');
  assert.equal(precipitation(1.25), '1.3 mm');
  assert.equal(precipitation(2.54, 'inch'), '0.1 in');
  assert.equal(precipitation(null), '—');
});

test('weather codes map to icons and labels', () => {
  assert.deepEqual(weatherCondition(0), { icon: 'sunny', label: 'Clear sky' });
  assert.deepEqual(weatherCondition(0, 0), { icon: 'moon', label: 'Clear night' });
  assert.deepEqual(weatherCondition(1, 0), { icon: 'moon', label: 'Mainly clear night' });
  assert.equal(weatherCondition(2).icon, 'partly-cloudy');
  assert.equal(weatherCondition(45).icon, 'fog');
  assert.equal(weatherCondition(61).icon, 'rain');
  assert.equal(weatherCondition(71).icon, 'snow');
  assert.equal(weatherCondition(95).icon, 'storm');
  assert.deepEqual(weatherCondition(1234), { icon: 'overcast', label: 'Conditions unavailable' });
});

test('labels use the location calendar, not the viewer timezone', () => {
  assert.equal(dateLabel('2026-12-25T23:30'), 'Friday, Dec 25, 2026');
  assert.equal(dateLabel('2026-12-25T00:05', { weekday: 'short' }), 'Fri');
  assert.equal(hourLabel('2026-12-25T00:00'), '12 AM');
  assert.equal(hourLabel('2026-12-25T12:00'), '12 PM');
  assert.equal(hourLabel('2026-12-25T13:00'), '1 PM');
});

test('hoursForDay filters hourly entries by date', () => {
  const forecast = { hourly: [{ time: '2026-12-25T01:00' }, { time: '2026-12-26T01:00' }] };
  assert.deepEqual(hoursForDay(forecast, '2026-12-25'), [{ time: '2026-12-25T01:00' }]);
  assert.deepEqual(hoursForDay(forecast, '2026-12-27'), []);
});

test('groupHoursByDay indexes hourly entries once per day', () => {
  const grouped = groupHoursByDay([
    { time: '2026-12-25T01:00' }, { time: '2026-12-25T02:00' }, { time: '2026-12-26T01:00' },
  ]);
  assert.deepEqual(grouped.get('2026-12-25'), [{ time: '2026-12-25T01:00' }, { time: '2026-12-25T02:00' }]);
  assert.deepEqual(grouped.get('2026-12-26'), [{ time: '2026-12-26T01:00' }]);
  assert.equal(grouped.get('2026-12-27'), undefined);
});
