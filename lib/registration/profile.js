const {
    BadRequestError, SettingModel, Types, UserModel, USER_GENDER_MALE, USER_GENDER_FEMALE, USER_GENDER_OTHER,
} = require('hydrooj');

const { normalizeMajor } = require('./majors');
const { normalizeYear } = require('./enrollment');

const OTHER = 'other';
const MAX_DISPLAY_NAME = 64;
const MAX_STUDENT_NUMBER = 64;
const MAX_SCHOOL_NAME = 100;

// Values accepted in the "gender" field of Hydro's user import JSON.
const IMPORT_GENDERS = new Map([
    ['male', USER_GENDER_MALE], ['m', USER_GENDER_MALE], ['男', USER_GENDER_MALE], [String(USER_GENDER_MALE), USER_GENDER_MALE],
    ['female', USER_GENDER_FEMALE], ['f', USER_GENDER_FEMALE], ['女', USER_GENDER_FEMALE], [String(USER_GENDER_FEMALE), USER_GENDER_FEMALE],
]);

// Form fields that are shown again after a failed submission. Passwords are never echoed.
const KEPT_FIELDS = {
    uname: 64,
    displayName: MAX_DISPLAY_NAME,
    registrationGender: 16,
    registrationSchoolName: MAX_SCHOOL_NAME,
    registrationStudentNumber: MAX_STUDENT_NUMBER,
};

class RegistrationProfileError extends BadRequestError {
    name = 'RegistrationProfileError';
    nolog = true;

    constructor(message) {
        super();
        this.msg = () => message;
    }
}

const MESSAGES = {
    displayName: 'Enter a valid full name.',
    gender: 'Select your gender.',
    school: 'Enter your full school name.',
    studentId: 'Enter a valid student number.',
    enrollmentYear: 'Select a valid enrollment year.',
    major: 'Select a major from the list.',
};

function formValue(value, maxLength) {
    if (typeof value !== 'string' || value.length > maxLength) return '';
    return value.normalize('NFKC').trim();
}

// Each returns the value to store, or '' when the input is not acceptable.
function normalizeDisplayName(value) {
    const displayName = formValue(value, MAX_DISPLAY_NAME);
    if (!displayName || displayName.length > MAX_DISPLAY_NAME || !Types.ShortString[1](displayName)
        || !SettingModel.DOMAIN_USER_SETTINGS_BY_KEY.displayName.validation(displayName)) return '';
    return displayName;
}

function normalizeSchool(value) {
    const name = typeof value === 'string' && value.length <= MAX_SCHOOL_NAME
        ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ') : '';
    if (!name || name.length > MAX_SCHOOL_NAME || /[<>\p{Cc}\p{Cf}]/u.test(name)) return '';
    return name;
}

function normalizeStudentNumber(value) {
    const studentNumber = formValue(value, MAX_STUDENT_NUMBER);
    if (studentNumber.length > MAX_STUDENT_NUMBER || !/^[\p{L}\p{N}][\p{L}\p{N}_.\/-]*$/u.test(studentNumber)) return '';
    return studentNumber;
}

function readSchool(body, schools) {
    let school = body.registrationSchoolName;
    if (school === undefined && typeof body.registrationSchool === 'string') {
        // Accept a registration form that was opened before the update.
        school = body.registrationSchool === OTHER ? body.registrationOtherSchool : schools.get(body.registrationSchool)?.name;
    }
    const name = normalizeSchool(school);
    if (!name) throw new RegistrationProfileError(MESSAGES.school);
    return name;
}

function readProfile(body, schools) {
    const displayName = normalizeDisplayName(body?.displayName);
    if (!displayName) throw new RegistrationProfileError(MESSAGES.displayName);

    const { registrationGender: gender } = body;
    if (gender !== 'male' && gender !== 'female') {
        throw new RegistrationProfileError(MESSAGES.gender);
    }

    const school = readSchool(body, schools);

    const studentNumber = normalizeStudentNumber(body.registrationStudentNumber);
    if (!studentNumber) throw new RegistrationProfileError(MESSAGES.studentId);

    const major = normalizeMajor(body.registrationMajor);
    if (!major) throw new RegistrationProfileError(MESSAGES.major);

    const enrollmentYear = normalizeYear(body.registrationEnrollmentYear);
    if (!enrollmentYear) throw new RegistrationProfileError(MESSAGES.enrollmentYear);

    const userFields = {
        gender: gender === 'male' ? USER_GENDER_MALE : USER_GENDER_FEMALE,
        school,
        studentId: studentNumber,
        major,
        enrollmentYear,
    };
    return { displayName, userFields };
}

function keptValues(body, schools) {
    const values = {
        registrationMajor: normalizeMajor(body?.registrationMajor),
        registrationEnrollmentYear: normalizeYear(body?.registrationEnrollmentYear),
    };
    for (const [key, maxLength] of Object.entries(KEPT_FIELDS)) {
        const value = body?.[key];
        if (typeof value === 'string') values[key] = value.slice(0, maxLength);
    }
    if (body?.registrationSchoolName === undefined && body?.registrationSchool) {
        const selected = body.registrationSchool === OTHER
            ? body.registrationOtherSchool : schools.get(body.registrationSchool)?.name;
        if (typeof selected === 'string') values.registrationSchoolName = selected.slice(0, MAX_SCHOOL_NAME);
    }
    return values;
}

/**
 * Applies the sign-up rules to a value changed on the settings page. An empty value is
 * only allowed while the stored value is still empty, so existing profiles cannot be
 * cleared, but users who never filled a field can still save their other settings.
 */
function checkedSetting(value, stored, normalize, message) {
    if (typeof value !== 'string') throw new RegistrationProfileError(message);
    // Unrelated edits must not rewrite previously imported values.
    if (value === stored) return value;
    if (!value.trim()) {
        if (stored) throw new RegistrationProfileError(message);
        return '';
    }
    const normalized = normalize(value);
    if (!normalized) throw new RegistrationProfileError(message);
    return normalized;
}

function checkedGender(value, stored) {
    const gender = [USER_GENDER_MALE, USER_GENDER_FEMALE, USER_GENDER_OTHER]
        .find((option) => value === option || value === String(option));
    const hadNoGender = stored == null || stored === '' || stored === false
        || stored === USER_GENDER_OTHER || stored === String(USER_GENDER_OTHER);
    if (gender === undefined || (gender === USER_GENDER_OTHER && !hadNoGender)) {
        throw new RegistrationProfileError(MESSAGES.gender);
    }
    return gender;
}

const domainFields = ['displayName'];
const accountFields = ['gender', 'school', 'studentId', 'major', 'enrollmentYear'];
function settingsFields(category) {
    return category === 'domain' ? domainFields : accountFields;
}

function checkSettings(args, user) {
    if (args.booleanKeys) {
        // Hydro applies these checkbox defaults after processing the individual settings.
        args.booleanKeys = Object.assign(Object.create(null), args.booleanKeys);
        for (const key of Object.keys(args.booleanKeys)) {
            const field = key.split('.', 1)[0];
            if (domainFields.includes(field) || accountFields.includes(field)) delete args.booleanKeys[key];
        }
    }
    if (args.category === 'domain') {
        if (Object.hasOwn(args, 'displayName')) {
            args.displayName = checkedSetting(args.displayName, user.displayName, normalizeDisplayName, MESSAGES.displayName);
        }
        return;
    }
    // Every non-domain category uses Hydro's shared account/preference settings dictionary.
    if (Object.hasOwn(args, 'school')) {
        args.school = checkedSetting(args.school, user.school, normalizeSchool, MESSAGES.school);
    }
    if (Object.hasOwn(args, 'studentId')) {
        args.studentId = checkedSetting(args.studentId, user.studentId, normalizeStudentNumber, MESSAGES.studentId);
    }
    if (Object.hasOwn(args, 'enrollmentYear')) {
        const stored = Number.isSafeInteger(user.enrollmentYear) ? String(user.enrollmentYear) : user.enrollmentYear;
        args.enrollmentYear = checkedSetting(args.enrollmentYear, stored, normalizeYear, MESSAGES.enrollmentYear);
    }
    if (Object.hasOwn(args, 'major')) {
        args.major = checkedSetting(args.major, user.major, normalizeMajor, MESSAGES.major);
    }
    if (Object.hasOwn(args, 'gender')) {
        args.gender = checkedGender(args.gender, user.gender);
    }
}

function parseImportGender(value) {
    if (value === USER_GENDER_MALE || value === USER_GENDER_FEMALE) return value;
    if (typeof value !== 'string') return undefined;
    return IMPORT_GENDERS.get(value.normalize('NFKC').trim().toLowerCase());
}

const fields = { displayName: normalizeDisplayName, school: normalizeSchool, studentId: normalizeStudentNumber, major: normalizeMajor, enrollmentYear: normalizeYear };
function normalizeFields(record) {
    const profile = {};
    for (const [key, normalize] of Object.entries(fields)) {
        const value = record[key];
        if (value == null || value === '') continue;
        const parsed = normalize(key === 'studentId' && Number.isSafeInteger(value) ? String(value) : value);
        if (!parsed) throw new RegistrationProfileError(MESSAGES[key]);
        profile[key] = parsed;
    }
    if (record.gender != null && record.gender !== '') {
        profile.gender = parseImportGender(record.gender);
        if (profile.gender === undefined) throw new RegistrationProfileError(MESSAGES.gender);
    }
    return profile;
}

function lineMessage(line, message, translate) {
    return translate('Line {0} — {1}').replace('{0}', String(line)).replace('{1}', () => translate(message));
}

// Match Hydro's tab-first grammar, including commas inside the fifth column.
// Keep unrelated metadata for other import plugins. Stop the entire batch
// before the native handler creates accounts if any profile is invalid.
function validateImport(raw, translate) {
    const messages = [];
    const records = [];
    const emails = new Map();
    const usernames = new Map();
    const users = raw.split('\n').map((line, index) => {
        if (!line.trim()) return line;
        const tabs = line.split('\t');
        const tabbed = tabs.length >= 3 && tabs.slice(0, 3).every((v) => v.trim());
        const parts = tabbed ? tabs : line.split(',');
        const cells = parts.slice(0, 4).map((v) => v.trim());
        if (!cells[0] || !cells[1] || !cells[2]) return line; // native validation
        const lineNumber = index + 1;
        try {
            const extra = parts.slice(4).join(tabbed ? '\t' : ',').trim();
            const obj = extra ? JSON.parse(extra) : {};
            if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new SyntaxError();
            const data = normalizeFields({ ...obj, displayName: cells[3] });
            const { displayName, ...account } = data;
            const result = [...cells.slice(0, 3), displayName || ''];
            if (extra) result.push(JSON.stringify({ ...obj, ...account }));
            // NFKC may introduce an ASCII comma into the name. Use Hydro's
            // native tab format so it does not split the name or trim JSON strings.
            if (result.some((value) => value.includes('\t'))) {
                throw new RegistrationProfileError('Do not mix tabs and commas as field separators.');
            }
            if (!Types.Email[1](cells[0]) || !Types.Username[1](cells[1]) || !Types.Password[1](cells[2])) {
                return cells.length < 4 ? line : result.join('\t');
            }
            // Hydro's database enforces uniqueness on canonical account keys.
            const email = UserModel._handleMailLower?.(cells[0]) || cells[0].toLowerCase();
            const username = cells[1].toLowerCase();
            for (const [key, seen, message] of [
                [email, emails, 'Same email as line {0}.'],
                [username, usernames, 'Same username as line {0}.'],
            ]) {
                if (seen.has(key)) {
                    messages.push(lineMessage(lineNumber, translate(message).replace('{0}', seen.get(key)), translate));
                } else seen.set(key, lineNumber);
            }
            records.push({ line: lineNumber, ...data });
            return cells.length < 4 ? line : result.join('\t');
        } catch (err) {
            if (!(err instanceof SyntaxError || err instanceof RegistrationProfileError)) throw err;
            messages.push(lineMessage(lineNumber, err instanceof SyntaxError
                ? 'Column 5 must contain a JSON object.' : err.msg(), translate));
            return '';
        }
    }).join('\n');
    return { users, records, messages };
}

module.exports = {
    RegistrationProfileError, readProfile, keptValues, checkSettings, settingsFields, parseImportGender,
    normalizeDisplayName, normalizeSchool, normalizeStudentNumber, normalizeFields, validateImport, lineMessage,
};
