// Operating stations on for an event? (events.stations; see lib/stations.js)
export const stationsOn = s => !!(s && s.on && Array.isArray(s.list) && s.list.length)
