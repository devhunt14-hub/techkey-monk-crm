const TIMEZONE = "Asia/Kolkata";

function getIstParts(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(d);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = Number(map.hour === "24" ? 0 : map.hour);
  const minute = Number(map.minute || 0);
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    hour,
    minute,
    totalMinutes: hour * 60 + minute
  };
}

function parseTimeMinutes(hhmm, fallbackMinutes) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!m) return fallbackMinutes;
  return Number(m[1]) * 60 + Number(m[2]);
}

function isSunday(dateStr) {
  const dt = new Date(`${dateStr}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.getUTCDay() === 0;
}

function getHolidayInfo(dateStr, companyLeaves = []) {
  if (isSunday(dateStr)) {
    return { isHoliday: true, reason: "Sunday Weekly Holiday" };
  }
  const leave = (companyLeaves || []).find((l) => l.date === dateStr);
  if (leave) {
    return { isHoliday: true, reason: `Company Leave${leave.reason ? `: ${leave.reason}` : ""}` };
  }
  return { isHoliday: false, reason: null };
}

function calculateSalaryRates(monthlySalary, workingDaysPerMonth = 26) {
  const salary = Math.max(0, Number(monthlySalary || 0));
  const dailySalary = salary / workingDaysPerMonth;
  const halfDaySalary = dailySalary / 2;
  // 15,000 / 26 / 8 = 72.1153... (Rs. 72.11)
  const hourlyRate = dailySalary / 8;
  const perMinuteRate = hourlyRate / 60;
  return {
    monthlySalary: salary,
    workingDaysPerMonth,
    dailySalary: +dailySalary.toFixed(2),
    halfDaySalary: +halfDaySalary.toFixed(2),
    hourlyRate: +hourlyRate.toFixed(2),
    perMinuteRate: +perMinuteRate.toFixed(4)
  };
}

function evaluateEmployeeDeductions(employee, attendanceRecords, bufferSettings, companyLeaves = []) {
  const shiftStartMins = parseTimeMinutes(bufferSettings.shiftStartTime, 9 * 60 + 30); // 09:30
  const bufferMins = Math.max(0, Number(bufferSettings.punchInBufferMinutes ?? 15)); // 15m -> 09:45
  const penaltyStreak = Math.max(1, Number(bufferSettings.consecutiveLatePenaltyDays ?? 3));
  const rates = calculateSalaryRates(employee.salary);

  const sorted = [...(attendanceRecords || [])].sort((a, b) =>
    String(a.work_date || "").localeCompare(String(b.work_date || "")) || a.id - b.id
  );

  // Deduplicate by work_date (earliest punch-in of the day determines lateness)
  const byDate = new Map();
  for (const rec of sorted) {
    if (!byDate.has(rec.work_date)) {
      byDate.set(rec.work_date, rec);
    }
  }

  let consecutiveLateDays = 0;
  let prevPresentDateStr = null;
  let totalLateMinutes = 0;
  let totalLateCount = 0;
  let halfDayPenalties = 0;
  let totalDeduction = 0;
  const dailyDetails = [];

  function hasMissingWorkingDayBetween(earlierStr, laterStr) {
    if (!earlierStr || !laterStr) return false;
    const startMs = Date.parse(`${earlierStr}T00:00:00Z`);
    const endMs = Date.parse(`${laterStr}T00:00:00Z`);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return false;
    for (let ms = startMs + 86400000; ms < endMs; ms += 86400000) {
      const midStr = new Date(ms).toISOString().slice(0, 10);
      if (!getHolidayInfo(midStr, companyLeaves).isHoliday) {
        return true;
      }
    }
    return false;
  }

  for (const [dateStr, rec] of byDate.entries()) {
    const holiday = getHolidayInfo(dateStr, companyLeaves);
    if (holiday.isHoliday) {
      dailyDetails.push({
        work_date: dateStr,
        lateMinutes: 0,
        deduction: 0,
        note: holiday.reason
      });
      continue;
    }

    if (prevPresentDateStr && hasMissingWorkingDayBetween(prevPresentDateStr, dateStr)) {
      consecutiveLateDays = 0;
    }
    prevPresentDateStr = dateStr;

    const ist = getIstParts(rec.punch_in_at);
    const lateFromStart = Math.max(0, ist.totalMinutes - shiftStartMins);

    if (lateFromStart > bufferMins) {
      totalLateCount += 1;
      consecutiveLateDays += 1;
      totalLateMinutes += lateFromStart;

      // Deduct from 9:30 AM until punch-in time
      let dayDeduction = lateFromStart * rates.perMinuteRate;
      let note = `Late ${lateFromStart}m (deducted from 09:30 AM)`;

      if (consecutiveLateDays % penaltyStreak === 0) {
        halfDayPenalties += 1;
        dayDeduction += rates.halfDaySalary;
        note += ` + Half-day penalty (${penaltyStreak} consecutive late days)`;
      }

      dayDeduction = +dayDeduction.toFixed(2);
      totalDeduction += dayDeduction;
      dailyDetails.push({
        work_date: dateStr,
        lateMinutes: lateFromStart,
        deduction: dayDeduction,
        note
      });
    } else {
      consecutiveLateDays = 0;
      dailyDetails.push({
        work_date: dateStr,
        lateMinutes: 0,
        deduction: 0,
        note: "On time"
      });
    }
  }

  totalDeduction = +totalDeduction.toFixed(2);
  const netSalary = Math.max(0, +(rates.monthlySalary - totalDeduction).toFixed(2));

  return {
    employeeId: employee.id,
    emp_id: employee.emp_id,
    full_name: employee.full_name,
    rates,
    daysPresent: byDate.size,
    totalLateCount,
    totalLateMinutes,
    halfDayPenalties,
    totalDeduction,
    netSalary,
    dailyDetails
  };
}

module.exports = {
  TIMEZONE,
  getIstParts,
  parseTimeMinutes,
  isSunday,
  getHolidayInfo,
  calculateSalaryRates,
  evaluateEmployeeDeductions
};
