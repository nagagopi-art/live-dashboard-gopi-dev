import { CATEGORY, FAULT_GROUP, SUB_CATEGORY, GZIP_MIN_BYTES } from './enum.js';
import { Client } from "minio";
import { gzip } from 'zlib';
import { promisify } from 'util';
const bucketName = process.env.MINIO_RESOURCE_BUCKET;

export const HOST_NAME = {
  NEXTVUE: 'nextvue',
  JAZADCO: 'jazadco',
  OMARSA: 'omarsa',
  STAGING: 'staging'
};

// IANA timezones covering all active farms -- shared by every job that needs to run
// per-farm-timezone (aeration uptime, 15-min feeder agg, feeder hourly mode spin feed, ...).
export const FARM_TIMEZONES = ['Asia/Riyadh', 'America/Guayaquil', 'Asia/Makassar', 'Asia/Kolkata', 'Indian/Antananarivo'];

const gzipAsync = promisify(gzip);

// Route middleware: gzip the response body when the client sends Accept-Encoding: gzip
// (browsers, Flutter http/Dio, OkHttp, URLSession decompress transparently). Handlers keep using
// response.send / response.json as usual. Bodies under GZIP_MIN_BYTES or already encoded are sent as is.
// Usage: router.get('/path', gzipResponse, handler);
export const gzipResponse = (request, response, next) => {
  response.vary('Accept-Encoding');
  if (!/\bgzip\b/i.test(request.headers['accept-encoding'] || '')) return next();

  const send = response.send.bind(response);
  response.send = (body) => {
    // response.send(object) calls response.json -> response.send(string); compress on that string/Buffer call
    const isText = typeof body === 'string';
    if ((!isText && !Buffer.isBuffer(body)) || response.get('Content-Encoding')
      || Buffer.byteLength(body) < GZIP_MIN_BYTES || [204, 304].includes(response.statusCode)) {
      return send(body);
    }
    if (isText && !response.get('Content-Type')) response.type('html'); // Express default for string bodies
    response.send = send;
    gzipAsync(body)
      .then(gzipped => {
        if (response.headersSent) return; // handler already sent another response meanwhile
        response.set('Content-Encoding', 'gzip');
        send(gzipped);
      })
      .catch(() => { if (!response.headersSent) send(body); });
    return response;
  };
  next();
};

export const getSlotDuration = (startTime, endTime, resetTime = 0) => {
  const normalizedStart = (startTime - resetTime + 1440) % 1440;
  const normalizedEnd = (endTime - resetTime + 1440) % 1440;
  let duration = normalizedEnd - normalizedStart;
  if (duration <= 0) duration += 1440;
  return duration;
}

export const calculateEpochBasedOnResetTime = (resetTime, dayStartEpoch, minutesOfTheDay) => {
  const minutesInSeconds = minutesOfTheDay * 60;
  if (minutesOfTheDay < resetTime) {
    return dayStartEpoch + 86400 + minutesInSeconds; // add 1 day
  } else {
    return dayStartEpoch + minutesInSeconds;
  }
}

export const isIsoDate = function (str) {
  if (!/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z/.test(str)) return false;
  const d = new Date(str);
  return d instanceof Date && !isNaN(d.getTime()) && d.toISOString() === str; // valid date 
}

export const range = (start, end, step) => {
  var range = [];
  var typeofStart = typeof start;
  var typeofEnd = typeof end;

  if (step === 0) {
    throw TypeError("Step cannot be zero.");
  }

  if (typeofStart == "undefined" || typeofEnd == "undefined") {
    throw TypeError("Must pass start and end arguments.");
  } else if (typeofStart != typeofEnd) {
    throw TypeError("Start and end arguments must be of same type.");
  }

  typeof step == "undefined" && (step = 1);

  if (end < start) {
    step = -step;
  }

  if (typeofStart == "number") {

    while (step > 0 ? end >= start : end <= start) {
      range.push(start);
      start += step;
    }

  } else if (typeofStart == "string") {

    if (start.length != 1 || end.length != 1) {
      throw TypeError("Only strings with one character are supported.");
    }

    start = start.charCodeAt(0);
    end = end.charCodeAt(0);

    while (step > 0 ? end >= start : end <= start) {
      range.push(String.fromCharCode(start));
      start += step;
    }

  } else {
    throw TypeError("Only string and number types are supported");
  }

  return range;

}
String.prototype.addSlashes = function () {
  //no need to do (str+'') anymore because 'this' can only be a string
  return this.replace(/[\\"']/g, '\\$&').replace(/\u0000/g, '\\0');
}
function addSlashes(object) {
  return (typeof object === 'object' ? JSON.stringify(object) : object).addSlashes();
}

export const generateNeo4jProps = ((object) => {
  return Object.keys(object).map((x) => {
    return `c.${x}=${typeof object[x] === 'number' || typeof object[x] === 'boolean' ? object[x] : "\"" + addSlashes(object[x]) + "\""}`
  }).join(",")
})


String.prototype.hashCode = function () {
  var hash = 0,
    i, chr;
  if (this.length === 0) return hash;
  for (i = 0; i < this.length; i++) {
    chr = this.charCodeAt(i);
    hash = ((hash << 5) - hash) + chr;
    hash |= 0; // Convert to 32bit integer
  }
  return hash;
}

export function format(date) {
  if (!(date instanceof Date)) {
    throw new Error('Invalid "date" argument. You must pass a date instance')
  }

  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')

  return `${year}-${month}-${day}`
}

Date.prototype.addDays = function (days) {
  var date = new Date(this.valueOf());
  date.setDate(date.getDate() + days);
  return date;
}


export function getLocalISOString(date) {
  const offset = date.getTimezoneOffset()
  const offsetAbs = Math.abs(offset)
  const isoString = new Date(date.getTime() - offset * 60 * 1000).toISOString()
  return `${isoString.slice(0, -1)}${offset > 0 ? '-' : '+'}${String(Math.floor(offsetAbs / 60)).padStart(2, '0')}:${String(offsetAbs % 60).padStart(2, '0')}`
}

export function getSqlTimeZoneFromTimezone(timezone) {
  if (typeof timezone === 'string' && timezone.trim() !== '') {
    return `AT TIME ZONE '${timezone}'`
  }
  return "";
}

export function getVoltageFaultNameFromFaultNo(faultNo) {
  try {
    switch (faultNo) {
      case 1:
        return "Power Fault"
        break;
      case 2:
        return "Phase Fault / Phase reversal fault"
        break;
      case 3:
        return "Under voltage fault"
        break;
      case 4:
        return "Over voltage fault"
        break;
      default:
        return "Others"
        break;
    }
  } catch (error) {
    return "other"
  }
}

export function getCurrentFaultNameFromFaultNo(faultNo) {
  try {
    switch (faultNo) {
      case 1:
        return "Under current fault"
        break;
      case 2:
        return "Over current fault"
        break;
      default:
        return "Others"
        break;
    }
  } catch (error) {
    return "other"
  }
}

// Device-fault report fault-code names — separate from the legacy helpers above so
// changing these never affects the existing insertFaultsToDB path. Source of truth:
// the starter fault-code table (vtg 1-5, current 1-3).
export function getStarterVoltageFaultName(faultNo) {
  switch (Number(faultNo)) {
    case 1: return "Power fault";
    case 2: return "Phase fault";
    case 3: return "Under-voltage fault";
    case 4: return "Over-voltage fault";
    case 5: return "Phase Reversal fault";
    default: return "Others";
  }
}

export function getAeratorCurrentFaultName(faultNo) {
  switch (Number(faultNo)) {
    case 1: return "Under-current fault";
    case 2: return "Over-current fault";
    case 3: return "Aerator not operated";
    default: return "Others";
  }
}


export function safeParseArray(str) {
  let parsed;

  try {
    parsed = JSON.parse(str);
    if (!Array.isArray(parsed)) {
      return []
    }
  } catch (error) {
    return [];
  }

  return parsed;
}


export const StringifyNeo4jJson = (object) => {
  try {
    const json = JSON.stringify(object);
    return json.replace(/"([^"]+)":/g, '$1:');
  } catch (error) {
    console.log(error)
  }
}


export function getDateInTimeZone(timeZone, date = new Date()) {
  const options = {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  };

  const formatter = new Intl.DateTimeFormat([], options);
  const formattedDate = formatter.format(date);

  // Convert formattedDate to a new Date object
  const [month, day, year, hour, minute, second] = formattedDate.match(/\d+/g);
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second));
}


// export function getTimezoneOffset(timeZone, date = new Date()) {
//   const dtf = new Intl.DateTimeFormat('en-US', {
//     timeZone,
//     year: 'numeric',
//     month: '2-digit',
//     day: '2-digit',
//     hour: '2-digit',
//     minute: '2-digit',
//     second: '2-digit',
//   });

//   const [{ value: month }, , { value: day }, , { value: year }, , { value: hour }, , { value: minute }, , { value: second }] = dtf.formatToParts(date);

//   // Create a new date object based on the formatted date parts
//   const utcDate = new Date(Date.UTC(year, month-1, day, hour, minute, second));

//   // Calculate the time-zone offset in minutes
//   const offset = (utcDate - date) / 60000;

//   return offset;
// }

export function getTimezoneOffset(timezone, now = new Date()) {
  const tzDate = new Date(now.toLocaleString('en-US', { timeZone: timezone }));
  const utcDate = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));

  // Calculate the difference in minutes
  const offset = (tzDate - utcDate) / (1000 * 60);

  // const offsetHours = Math.floor(Math.abs(offset) / 60);
  // const offsetMinutes = Math.abs(offset) % 60;
  // const sign = offset >= 0 ? "+" : "-";
  return offset;
}

// Create a mapping of alphabet to number
const alphabetToNumberMap = {
  1: 'A', 2: 'B', 3: 'C', 4: 'D', 5: 'E', 6: 'F', 7: 'G', 8: 'H', 9: 'I', 10: 'J',
  11: 'K', 12: 'L', 13: 'M', 14: 'N', 15: 'O', 16: 'P', 17: 'Q', 18: 'R', 19: 'S', 20: 'T',
  21: 'U', 22: 'V', 23: 'W', 24: 'X', 25: 'Y', 26: 'Z'
};

// Function to get the alphabet from the number
export function getAlphabetFromNumber(number) {
  return alphabetToNumberMap[number] || null;
}

export function convertTZ(date, tzString) {
  return new Date((typeof date === "string" ? new Date(date) : date).toLocaleString("en-US", { timeZone: tzString }));
}
export function getHourFromTimeZone(timezone) {
  const date = new Date();
  const hour = Number(
    date.toLocaleString("en-US", { timezone, hour: "2-digit", hour12: false })
  );
  return hour;
}

export function getDateString(val) {
  if (!val) return '';
  if (typeof val === 'string') return val.slice(0, 10);
  try { return new Date(val).toISOString().slice(0, 10); } catch { return ''; }
}

// Helper function for alphanumeric sorting
export function alphanumericSort(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

// Function to map fault codes to categories and subcategories
export const getFaultCategoryAndSubCategory = (faultCode, isReboot, fdcFault) => {
  let category, subCategory;

  // Handle Device Reboot cases
  if (faultCode === "DR" && isReboot !== undefined) {
    category = CATEGORY.DEVICE_REBOOT;
    switch (isReboot) {
      case 0:
        subCategory = SUB_CATEGORY.UNKNOWN_REASON;
        break;
      case 1:
        subCategory = SUB_CATEGORY.POWER_ON_EVENT;
        break;
      case 2:
        subCategory = SUB_CATEGORY.EXTERNAL_TRIGGER;
        break;
      case 3:
        subCategory = SUB_CATEGORY.SYSTEM_REBOOT;
        break;
      case 4:
        subCategory = SUB_CATEGORY.EXCEPTION_PANIC;
        break;
      case 5:
        subCategory = SUB_CATEGORY.INTERRUPT_WATCHDOG;
        break;
      case 6:
        subCategory = SUB_CATEGORY.TASK_WATCHDOG;
        break;
      case 7:
        subCategory = SUB_CATEGORY.OTHER_WATCHDOGS;
        break;
      case 8:
        subCategory = SUB_CATEGORY.DEEP_SLEEP_WAKEUP;
        break;
      case 9:
        subCategory = SUB_CATEGORY.BROWNOUT_RESET;
        break;
      case 10:
        subCategory = SUB_CATEGORY.SDIO;
        break;
      default:
        subCategory = SUB_CATEGORY.UNKNOWN_REASON;
    }
  }
  // Handle FDS cases
  else if (faultCode === "FDS" && fdcFault !== undefined) {
    category = CATEGORY.FDS;
    switch (fdcFault) {
      case 101:
        subCategory = SUB_CATEGORY.SPINNER_MOTOR_OVER_CURRENT_FAULT;
        break;
      case 102:
        subCategory = SUB_CATEGORY.SPINNER_MOTOR_UNDER_CURRENT_FAULT;
        break;
      case 107:
        subCategory = SUB_CATEGORY.SPINNER_MOTOR_SHAFT_LOCK;
        break;
      case 103:
        subCategory = SUB_CATEGORY.SPINNER_MOTOR_OVER_VOLTAGE;
        break;
      case 104:
        subCategory = SUB_CATEGORY.SPINNER_MOTOR_UNDER_VOLTAGE;
        break;
      case 105:
        subCategory = SUB_CATEGORY.SPINNER_MOTOR_FLUX_ISSUE;
        break;
      case 106:
        subCategory = SUB_CATEGORY.SPINNER_MOTOR_OVER_TEMPERATURE;
        break;
      case 108:
        subCategory = SUB_CATEGORY.SPINNER_MOTOR_OUTPUT_LOSS;
        break;
      case 109:
        subCategory = SUB_CATEGORY.SPINNER_DRIVE_GATE_KILL_FAULT;
        break;
      case 110:
        subCategory = SUB_CATEGORY.SPINNER_DRIVE_EXECUTION_FAULT;
        break;
      case 111:
        subCategory = SUB_CATEGORY.SPINNER_DRIVE_PARAMETER_LOAD_FAULT;
        break;
      case 112:
        subCategory = SUB_CATEGORY.SPINNER_DRIVE_UART_LINK_BREAK;
        break;
      case 113:
        subCategory = SUB_CATEGORY.SPINNER_DRIVE_HALL_TIMEOUT;
        break;
      case 114:
        subCategory = SUB_CATEGORY.SPINNER_DRIVE_HALL_INVALID_FAULT;
        break;
      case 115:
        subCategory = SUB_CATEGORY.SPINNER_DRIVE_COMMUNICATION_FAULT;
        break;
      case 203:
        subCategory = SUB_CATEGORY.AUGER_MOTOR_FAULT;
        break;
      case 202:
        subCategory = SUB_CATEGORY.AUGER_STUCK_FAULT;
        break;
      case 1:
        subCategory = SUB_CATEGORY.CONTROLLER_RESTART;
        break;
      default:
        subCategory = faultCode; // fallback to fault code
    }
  }
  // Handle specific fault codes
  else {
    switch (faultCode) {
      case "SDC":
        category = CATEGORY.NETWORK;
        subCategory = SUB_CATEGORY.SOCKET_DISCONNECTED;
        break;
      case "FDC":
        category = CATEGORY.FDS;
        subCategory = SUB_CATEGORY.COMMUNICATION_FAULT;
        break;
      case "RFD":
        category = CATEGORY.FDS;
        subCategory = SUB_CATEGORY.REPEATED_FDS_FAULT;
        break;
      case "PFD":
        category = CATEGORY.FEEDING;
        subCategory = SUB_CATEGORY.PARTIAL_FEED_DISPENSE;
        break;
      case "FST":
        category = CATEGORY.FEEDING;
        subCategory = SUB_CATEGORY.FEED_STUCK;
        break;
      case "ICF":
        category = CATEGORY.CONFIG;
        subCategory = SUB_CATEGORY.INVALID_CONFIGURATION;
        break;
      case "LBT":
        category = CATEGORY.BATTERY;
        subCategory = SUB_CATEGORY.LOW_BATTERY;
        break;
      case "LR":
        category = CATEGORY.NETWORK;
        subCategory = SUB_CATEGORY.LOW_RSSI;
        break;
      default:
        // For manual or other cases, use default mapping
        if (faultCode === "manual") {
          category = CATEGORY.FEEDING;
          subCategory = SUB_CATEGORY.FEED_NOT_DISPENSING;
        } else {
          category = FAULT_GROUP.FAULT;
          subCategory = faultCode;
        }
    }
  }

  return { category, subCategory };
};


// upload file to minio 
export const uploadFileToMinio = async (fileName, base64image) => {
  try {
    const minioUrl = new URL(process.env.MINIO_RESOURCE_URL);
    const minioClient = new Client({
      endPoint: minioUrl.hostname,
      port: minioUrl.port ? parseInt(minioUrl.port) : null,
      useSSL: minioUrl.protocol === 'https:',
      accessKey: process.env.MINIO_ACCESSKEY,
      secretKey: process.env.MINIO_SECRETKEY
    });
    // Get the MIME type based on the file extension
    // const contentType = mime.lookup(fileName);

    // Prepare the upload options with the MIME type
    const metaData = {
      'Content-Type': 'image/png' // Specify the correct MIME type
    };

    const base64Data = base64image.replace(/^data:image\/(png|jpeg|jpg);base64,/, '');

    const buffer = Buffer.from(base64Data, 'base64');

    // Upload the file to Minio
    await minioClient.putObject(bucketName, fileName, buffer, buffer.length, metaData);
    let fileUrl = `${process.env.MINIO_RESOURCE_URL}/${process.env.MINIO_RESOURCE_BUCKET}/${fileName}`;
    return fileUrl;
  } catch (error) {
    console.log(error);
    return ""
  }
}

export const uploadBufferToMinio = async (fileName, buffer, mimeType) => {
  try {
    const minioUrl = new URL(process.env.MINIO_RESOURCE_URL);
    const minioClient = new Client({
      endPoint: minioUrl.hostname,
      port: minioUrl.port ? parseInt(minioUrl.port) : null,
      useSSL: minioUrl.protocol === 'https:',
      accessKey: process.env.MINIO_ACCESSKEY,
      secretKey: process.env.MINIO_SECRETKEY
    });
    const metaData = { 'Content-Type': mimeType || 'application/octet-stream' };
    await minioClient.putObject(bucketName, fileName, buffer, buffer.length, metaData);
    return `${process.env.MINIO_RESOURCE_URL}/${process.env.MINIO_RESOURCE_BUCKET}/${fileName}`;
  } catch (error) {
    console.log(error);
    return '';
  }
};

export function getDaysSinceEpoch(tz, resetTime) {
  const currentDate = convertTZ(new Date(), tz);
  if (resetTime !== undefined) {
    const currentMinutes = currentDate.getHours() * 60 + currentDate.getMinutes();
    if (currentMinutes < resetTime) {
      currentDate.setDate(currentDate.getDate() - 1);
    }
  }
  const epoch = convertTZ(new Date('1970-01-01T00:00:00Z'), 'UTC');
  return Math.floor((currentDate - epoch) / (1000 * 60 * 60 * 24));
}

function hasObjectChanged(incoming, existing) {
  if (incoming === null || typeof incoming !== 'object') {
    return incoming !== existing;
  }
  for (const [key, value] of Object.entries(incoming)) {
    if (hasObjectChanged(value, existing?.[key])) return true;
  }
  return false;
}

export function diffHydrophoneControls(incoming, existing) {
  const changes = {};
  for (const [key, value] of Object.entries(incoming)) {
    const existingValue = existing[key];
    const isDifferent = (value !== null && typeof value === 'object')
      ? hasObjectChanged(value, existingValue)
      : value !== existingValue;
    if (isDifferent) {
      changes[key] = { from: existingValue, to: value };
    }
  }
  return { hasChanges: Object.keys(changes).length > 0, changes };
}

export function getDayStartEpochUTC(dateStr, timeZone) {
  const [year, month, day] = dateStr.split("-").map(Number);

  // Create a UTC date first (temporary)
  const utcDate = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));

  // Get timezone offset at that date
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });

  const parts = formatter.formatToParts(utcDate);

  const map = {};
  for (const { type, value } of parts) {
    if (type !== "literal") map[type] = value;
  }

  // This reconstructs the same "local time" as UTC
  const asUTC = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(map.hour),
    Number(map.minute),
    Number(map.second)
  );

  // Offset = difference between constructed UTC and original UTC
  const offsetSeconds = (asUTC - utcDate.getTime()) / 1000;

  // Return corrected epoch
  return Math.floor(utcDate.getTime() / 1000 - offsetSeconds);
}

export const TIME_TOLERANCE_MS = 1 * 60 * 1000;

export const isTimeOverlapping = (primary, other) => {
  const pStart = new Date(primary.modeStartTime).getTime();
  const pEnd = new Date(primary.modeEndTime).getTime();
  const oStart = new Date(other.modeStartTime).getTime();
  const oEnd = new Date(other.modeEndTime).getTime();
  return oStart <= pEnd + TIME_TOLERANCE_MS && oEnd >= pStart - TIME_TOLERANCE_MS;
};