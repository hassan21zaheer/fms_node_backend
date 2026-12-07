// Port of App\Support\PhoneNumber::forWhatsApp().
function forWhatsApp(phone, defaultCountryCode) {
  const raw = String(phone ?? '').trim();
  const digits = raw.replace(/\D+/g, '');
  const code = String(defaultCountryCode ?? '').replace(/\D+/g, '');

  if (digits === '') return '';

  if (raw.startsWith('+')) return digits;

  if (digits.startsWith('00')) return digits.slice(2);

  if (code === '') return digits;

  if (digits.startsWith('0')) return code + digits.replace(/^0+/, '');

  if (digits.startsWith(code) && digits.length > code.length + 7) return digits;

  return code + digits;
}

module.exports = { forWhatsApp };
