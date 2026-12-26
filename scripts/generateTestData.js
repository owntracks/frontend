/**
 * Generate a synthetic OwnTracks Recorder store: two friends with years of
 * dense location history. Meant for reproducing performance problems.
 *
 * The output is deterministic for a given set of options, except for the last
 * day if that is today: it ends at the current time.
 * See the "Performance test data" section in README.md for usage.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    out: { type: "string", default: "perf-store" },
    years: { type: "string", default: "2" },
    // Seconds between two points while moving
    interval: { type: "string", default: "7" },
    // Last day of data (YYYY-MM-DD), defaults to today
    end: { type: "string", default: new Date().toISOString().slice(0, 10) },
    seed: { type: "string", default: "1" },
  },
});

const DAYS = Math.round(Number(args.years) * 365.25);
const INTERVAL = Number(args.interval);
const SEED = Number(args.seed);
const END_DAY = Date.parse(`${args.end}T00:00:00Z`) / 1000;
if (
  !(DAYS >= 1) ||
  !(INTERVAL >= 1) ||
  isNaN(SEED) ||
  isNaN(END_DAY) ||
  // Date.parse() turns February 31 into March 3
  new Date(END_DAY * 1000).toISOString().slice(0, 10) !== args.end ||
  END_DAY > Date.now() / 1000
) {
  console.error(
    "Invalid --years, --interval, --seed or --end (YYYY-MM-DD, not in future)"
  );
  process.exit(1);
}

const OUT = resolve(args.out);
const MARKER = ".generated-test-data";
const DAY = 86400;
const HOUR = 3600;
const FIRST_DAY = END_DAY - (DAYS - 1) * DAY;
// Never generate points in the future
const CUTOFF = Math.min(END_DAY + DAY, Math.floor(Date.now() / 1000));
// Daily routines are in local time; ignoring DST is good enough here
const UTC_OFFSET = HOUR;
const STATIONARY_INTERVAL = 30 * 60;

/** Small seedable PRNG (mulberry32), returns floats in [0, 1). */
const createRandom = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const place = (lat, lon, alt, ssid = null, region = null) => ({
  lat,
  lon,
  alt,
  ssid,
  region,
});

const SHARED = {
  bar: place(52.4996, 13.4183, 35, "bar-guest"),
  park: place(52.4735, 13.4019, 48),
  cinema: place(52.5096, 13.3735, 36),
  lake: place(52.4419, 13.1902, 33),
  potsdam: place(52.4009, 13.0591, 35),
  airport: place(52.3667, 13.5033, 46, "airport-free"),
};

const USERS = [
  {
    name: "alice",
    device: "pixel",
    tid: "AL",
    label: "Alice",
    workStart: 8.5,
    commute: "car",
    places: {
      home: place(52.5411, 13.4132, 52, "alice-home", "Home"),
      work: place(52.5063, 13.3321, 38, "office-west", "Work"),
      lunch: place(52.5031, 13.3275, 38),
      gym: place(52.5296, 13.3849, 40, "gym", "Gym"),
      shop: place(52.5462, 13.4215, 54),
      parents: place(52.7551, 13.2417, 40, "parents", "Parents"),
    },
  },
  {
    name: "bob",
    device: "iphone",
    tid: "BO",
    label: "Bob",
    workStart: 9.25,
    commute: "bike",
    places: {
      home: place(52.4779, 13.4391, 37, "bob-home", "Home"),
      work: place(52.5219, 13.4132, 36, "office-mitte", "Work"),
      lunch: place(52.5251, 13.4021, 36),
      gym: place(52.4868, 13.4252, 38, "climbing", "Gym"),
      shop: place(52.4811, 13.4342, 37),
      parents: place(52.3412, 14.5506, 32, "parents", "Parents"),
    },
  },
];

// Holidays both friends take together, repeated every year
const HOLIDAYS = [
  { day: 60, length: 9, lat: 41.3874, lon: 2.1686, alt: 12 },
  { day: 190, length: 14, lat: 38.7223, lon: -9.1393, alt: 45 },
  { day: 300, length: 7, lat: 47.2692, lon: 11.4041, alt: 574 },
];

const SPEED_KMH = { walk: 5, bike: 17, car: 38, highway: 95 };

const distance = (a, b) => {
  const x = (b.lon - a.lon) * Math.cos(((a.lat + b.lat) * Math.PI) / 360);
  return Math.hypot(x, b.lat - a.lat) * 111195;
};

const bearing = (a, b) => {
  const x = (b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180);
  return Math.round(
    ((Math.atan2(x, b.lat - a.lat) * 180) / Math.PI + 360) % 360
  );
};

/** Create a winding route between two places, as points every ~40 m. */
const createRoute = (from, to, random) => {
  const length = distance(from, to);
  const steps = Math.max(8, Math.ceil(length / 40));
  const waves = [1, 2, 3, 5, 9, 17, 31].map((frequency) => ({
    frequency,
    amplitude: ((random() - 0.5) * 0.35) / frequency,
    phase: random() * Math.PI * 2,
  }));
  const hill = random() * Math.min(120, length / 150);
  const points = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const envelope = Math.sin(Math.PI * t);
    const offset =
      envelope *
      waves.reduce(
        (sum, w) =>
          sum + w.amplitude * Math.sin(w.frequency * Math.PI * 2 * t + w.phase),
        0
      );
    const dLat = to.lat - from.lat;
    const dLon = to.lon - from.lon;
    points.push({
      lat: from.lat + dLat * t - dLon * offset * 0.6,
      lon: from.lon + dLon * t + dLat * offset * 1.6,
      alt: from.alt + (to.alt - from.alt) * t + hill * envelope,
    });
  }
  return points;
};

/** Decisions both friends share, so that they actually meet. */
const getSharedPlan = (dayIndex) => {
  const random = createRandom(SEED * 7919 + dayIndex);
  const holiday = HOLIDAYS.find(
    (h) => dayIndex % 365 >= h.day && dayIndex % 365 < h.day + h.length
  );
  const spots = ["bar", "park", "cinema"];
  const trips = ["lake", "potsdam", "park"];
  return {
    holiday,
    holidayDay: holiday ? (dayIndex % 365) - holiday.day : null,
    evening: random() < 0.25 ? spots[Math.floor(random() * 3)] : null,
    trip: random() < 0.5 ? trips[Math.floor(random() * 3)] : null,
    // Places visited during a holiday day, as offsets from the hotel
    sights: Array.from({ length: 4 }, () => ({
      dLat: (random() - 0.5) * 0.09,
      dLon: (random() - 0.5) * 0.12,
    })),
  };
};

const generateUser = (user, userIndex) => {
  const random = createRandom(SEED * 104729 + userIndex);
  const { places } = user;
  const topic = `owntracks/${user.name}/${user.device}`;
  const recDir = join(OUT, "rec", user.name, user.device);
  mkdirSync(recDir, { recursive: true });

  let clock = FIRST_DAY - UTC_OFFSET;
  let at = places.home;
  let battery = 100;
  let count = 0;
  let last = null;
  let month = null;
  let lines = [];
  const routes = new Map();

  const flush = () => {
    if (lines.length) {
      writeFileSync(join(recDir, `${month}.rec`), lines.join(""));
    }
    lines = [];
  };

  const emit = (position, { trigger, velocity = 0, course, poi }) => {
    if (clock >= CUTOFF) return;
    // Mostly good GPS fixes with the occasional bad outlier
    const bad = random() < 0.004;
    const acc = bad
      ? 150 + Math.round(random() * 1500)
      : 4 + Math.round(random() ** 3 * 40);
    const noise = (acc / 111195) * 0.5;
    const moving = velocity > 0;
    const location = {
      _type: "location",
      BSSID: position.ssid ? "02:00:00:00:00:01" : undefined,
      SSID: position.ssid ?? undefined,
      acc,
      alt: Math.round(position.alt + (random() - 0.5) * 6),
      batt: Math.round(battery),
      bs: position.region === "Home" && !moving ? 2 : 1,
      cog: course,
      conn: position.ssid ? "w" : "m",
      created_at: clock + 1,
      inregions: position.region ? [position.region] : undefined,
      lat: Number((position.lat + (random() - 0.5) * noise).toFixed(6)),
      lon: Number((position.lon + (random() - 0.5) * noise * 1.6).toFixed(6)),
      m: moving ? 2 : 1,
      poi,
      t: trigger,
      tid: user.tid,
      topic,
      tst: clock,
      vac: 3,
      vel: Math.round(velocity),
    };
    const iso = new Date(clock * 1000).toISOString().slice(0, 19) + "Z";
    if (iso.slice(0, 7) !== month) {
      flush();
      month = iso.slice(0, 7);
    }
    lines.push(`${iso}\t${"*".padEnd(18)}\t${JSON.stringify(location)}\n`);
    // Phones sometimes deliver queued points late, i.e. out of order
    const n = lines.length;
    if (n > 1 && random() < 0.002) {
      [lines[n - 1], lines[n - 2]] = [lines[n - 2], lines[n - 1]];
    }
    last = location;
    count++;
  };

  /** Stay at the current place until the given time. */
  const stay = (until, poi) => {
    if (poi) emit(at, { trigger: "u", poi });
    while (clock + STATIONARY_INTERVAL < until) {
      clock += STATIONARY_INTERVAL;
      battery =
        at.region === "Home"
          ? Math.min(100, battery + 12)
          : Math.max(5, battery - 1.2);
      emit(at, { trigger: "p" });
    }
    clock = Math.max(clock, until);
  };

  /** Travel to another place, publishing a point every INTERVAL seconds. */
  const travel = (to, mode) => {
    // Alternate between a few variants of each route
    const key = [at.lat, at.lon, to.lat, to.lon, Math.floor(random() * 3)];
    const id = key.join();
    if (!routes.has(id)) routes.set(id, createRoute(at, to, random));
    const route = routes.get(id);
    const averageSpeed = SPEED_KMH[mode] * (0.85 + random() * 0.3);
    let i = 0;
    let progress = 0;
    while (i < route.length - 1) {
      // Occasional stops, e.g. at traffic lights
      const speed = random() < 0.08 ? 0 : averageSpeed * (0.6 + random() * 0.8);
      let remaining = (speed / 3.6) * INTERVAL;
      while (i < route.length - 1 && remaining > 0) {
        const left = distance(route[i], route[i + 1]) * (1 - progress);
        if (left > remaining) {
          progress += (remaining / left) * (1 - progress);
          remaining = 0;
        } else {
          remaining -= left;
          progress = 0;
          i++;
        }
      }
      clock += INTERVAL;
      battery = Math.max(5, battery - INTERVAL / 700);
      const a = route[i];
      const b = route[Math.min(i + 1, route.length - 1)];
      emit(
        {
          lat: a.lat + (b.lat - a.lat) * progress,
          lon: a.lon + (b.lon - a.lon) * progress,
          alt: a.alt,
        },
        { trigger: "t", velocity: speed, course: bearing(a, b) }
      );
    }
    at = to;
  };

  /** Wander around the current place and come back, e.g. a run or a stroll. */
  const wander = (minutes, mode) => {
    const start = at;
    const radius = ((SPEED_KMH[mode] * minutes) / 60 / 4 / 111.195) * 0.8;
    const angle = random() * Math.PI * 2;
    const corners = [0, 1, 2].map((n) => ({
      ...place(
        start.lat + Math.sin(angle + n * 1.3) * radius,
        start.lon + Math.cos(angle + n * 1.3) * radius * 1.6,
        start.alt
      ),
    }));
    [...corners, start].forEach((corner) => travel(corner, mode));
  };

  for (let dayIndex = 0; dayIndex < DAYS; dayIndex++) {
    const midnight = FIRST_DAY + dayIndex * DAY - UTC_OFFSET;
    const hour = (h) => Math.round(midnight + (h + random() * 0.4) * HOUR);
    const weekday = new Date((midnight + 12 * HOUR) * 1000).getUTCDay();
    const plan = getSharedPlan(dayIndex);

    if (plan.holiday) {
      const { lat, lon, alt, length } = plan.holiday;
      const hotel = place(lat, lon, alt, "hotel-guest");
      if (plan.holidayDay === 0) {
        stay(hour(8));
        travel(SHARED.airport, "car");
        stay(hour(11));
        // No points while in the air
        clock += 3 * HOUR;
        at = place(lat + 0.08, lon + 0.09, alt, "airport-free");
        emit(at, { trigger: "u" });
        travel(hotel, "car");
      } else if (plan.holidayDay === length - 1) {
        stay(hour(10));
        travel(place(lat + 0.08, lon + 0.09, alt, "airport-free"), "car");
        stay(hour(13));
        clock += 3 * HOUR;
        at = SHARED.airport;
        emit(at, { trigger: "u" });
        travel(places.home, "car");
        continue;
      } else {
        stay(hour(9.5));
        plan.sights.forEach(({ dLat, dLon }, n) => {
          const sight = place(lat + dLat, lon + dLon, alt + 20);
          travel(sight, n % 2 ? "bike" : "walk");
          stay(clock + 40 * 60, n === 0 ? `Sight #${dayIndex}` : undefined);
        });
        travel(hotel, "bike");
      }
      battery = 100;
      continue;
    }

    if (weekday >= 1 && weekday <= 5) {
      if (random() < 0.3) {
        stay(hour(6.3));
        wander(40, "walk");
      }
      stay(hour(user.workStart - 0.6));
      travel(places.work, user.commute);
      stay(hour(12.2));
      travel(places.lunch, "walk");
      stay(clock + 35 * 60);
      travel(places.work, "walk");
      stay(hour(17.3));
      if (plan.evening) {
        travel(SHARED[plan.evening], user.commute);
        stay(hour(22), random() < 0.2 ? `Meetup #${dayIndex}` : undefined);
      } else if (random() < 0.45) {
        travel(places.gym, user.commute);
        stay(clock + 80 * 60);
      }
      travel(places.home, user.commute);
      if (!plan.evening && random() < 0.4) {
        stay(clock + 30 * 60);
        wander(45, "walk");
      }
    } else {
      stay(hour(9.5));
      travel(places.shop, "walk");
      stay(clock + 30 * 60);
      travel(places.home, "walk");
      if (plan.trip) {
        stay(hour(12.5));
        travel(SHARED[plan.trip], "car");
        stay(clock + 30 * 60, `Trip #${dayIndex}`);
        wander(110, "walk");
        travel(places.home, "car");
      } else if (random() < 0.35) {
        stay(hour(12));
        travel(places.parents, "highway");
        stay(hour(17.5));
        travel(places.home, "highway");
      } else {
        stay(hour(14));
        wander(90, "bike");
      }
    }
  }
  // Rest of the last day; everything after CUTOFF is dropped
  stay(CUTOFF);
  flush();

  // Last position, name of the user and friends list as kept by the recorder
  const lastDir = join(OUT, "last", user.name, user.device);
  mkdirSync(lastDir, { recursive: true });
  writeFileSync(
    join(lastDir, `${user.name}-${user.device}.json`),
    JSON.stringify({ ...last, username: user.name, device: user.device })
  );
  const cardDir = join(OUT, "cards", user.name);
  mkdirSync(cardDir, { recursive: true });
  writeFileSync(
    join(cardDir, `${user.name}.json`),
    JSON.stringify({ _type: "card", name: user.label, tid: user.tid })
  );
  return count;
};

// Only ever clear directories created by this script
if (existsSync(OUT) && readdirSync(OUT).length > 0) {
  if (!existsSync(join(OUT, MARKER))) {
    console.error(`${OUT} is not empty and wasn't created by this script`);
    process.exit(1);
  }
  rmSync(OUT, { recursive: true });
}
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, MARKER), `${JSON.stringify(args)}\n`);

// Input for `ocat --load=friends`, one "user-device [friends]" per line
writeFileSync(
  join(OUT, "friends.txt"),
  USERS.map((user) => {
    const friends = USERS.filter((other) => other !== user).map(
      (other) => `${other.name}/${other.device}`
    );
    return `${user.name}-${user.device} ${JSON.stringify(friends)}\n`;
  }).join("")
);

let total = 0;
USERS.forEach((user, index) => {
  const count = generateUser(user, index);
  total += count;
  console.log(`${user.name}/${user.device}: ${count} locations`);
});
console.log(`Total: ${total} locations in ${OUT}`);
