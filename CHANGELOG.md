# Changelog

Release steps: see [RELEASE.md](RELEASE.md).

---

## 1.0.20

- اگر برنامه در سینی ویندوز باز باشد، اجرای دوباره پنجرهٔ همان برنامه را جلو می‌آورد و فرایند دوم ساخته نمی‌شود.
- بررسی به‌روزرسانی تا ۶۰ ثانیه صبر می‌کند تا در شبکهٔ کند به گیت‌هاب نرسد.

## 1.0.18

- سوابق تماس دیگر به ۵۰۰ مورد محدود نیست؛ همهٔ تماس‌ها ذخیره می‌شوند و با به‌روزرسانی پاک نمی‌شوند.
- اگر نزدیک پایان زنگ پاسخ بدهید، تماس به‌خاطر رد خودکار ۳۰ ثانیه‌ای قطع نمی‌شود. CANCEL دیررس بعد از پاسخ هم تماس را نمی‌بندد.
- انتخاب داخلی گیر نمی‌کند. اگر داخلی دیگری از قبل مال شما باشد، اول آزاد می‌شود؛ اگر خطا باشد روی صفحه می‌ماند.
- خطاها در کنسول و فایل لاگ روزانه نوشته می‌شوند (حتی اگر ثبت لاگ در تنظیمات خاموش باشد).

## 1.0.15

- انتقال دیگر بلافاصله قطع نمی‌شود. ایزابل گاهی «موفق» می‌فرستد در حالی که مقصد هنوز زنگ می‌خورد؛ تماس تا پاسخ مقصد باز می‌ماند.
- اگر مقصد جواب بدهد، انتقال تمام می‌شود. اگر جواب ندهد، تماس قبلی برمی‌گردد.

## 1.0.14

- با زدن «انتقال» صفحه‌کلید شماره باز می‌شود (مثل شماره‌گیر)؛ می‌توان رقم زد یا از تماس‌های اخیر انتخاب کرد.
- اگر مقصد پاسخ ندهد، تماس قبلی برمی‌گردد و اپراتور دوباره می‌تواند صحبت کند.
- انتقال به شمارهٔ بیرونی مثل تماس خروجی است: در ایزابل اگر مسیر خارج با ۹ باشد، همان ۹ را قبل از شماره بزنید.
- برنامه فقط یک‌بار اجرا می‌شود؛ اجرای دوباره همان پنجره را جلو می‌آورد.

## 1.0.13

- انتقال تماس پاسخ‌داده‌شده به داخلی دیگر از طریق ایزابل (انتقال کور / REFER).
- دکمهٔ «انتقال» فقط بعد از پاسخ به تماس نشان داده می‌شود؛ می‌توان شماره را تایپ کرد یا از تماس‌های اخیر انتخاب کرد.
- قبل از انتقال، تماس در انتظار می‌رود؛ اگر موزیک انتظار روی ایزابل فعال باشد، تماس‌گیرنده آن را می‌شنود. اگر انتقال ناموفق باشد، مکالمه برمی‌گردد.
- انتقال مشاوره‌ای (صحبت با مقصد و بعد انتقال) در این نسخه نیست. روی ایزابل باید انتقال برای این داخلی مجاز باشد.

## 1.0.12

- Blind transfer (REFER) to another Issabel extension from an answered call. The peer must allow transfers. Attended transfer is not included yet.

## 1.0.9

- Overnight and 24-hour shifts stay active until the API end time (for example 08:00 the next day).
- The 112 form on HTTPS receives incoming calls and nuisance reports (separate Socket.IO on HTTP 3920 and HTTPS 3921).
- Call time sent to the form is Asia/Tehran wall clock, not UTC.
- Shift start and end on login and profile are shown in Jalali.

## 1.0.3

- Login and shift APIs use `user` (SSO) + `member` (person); occupancy is keyed by 10-digit national code.
- Login reads today’s shifts from `data.shifts` and the current window from `data.shift`.
- National codes keep leading zeros; Persian digits are converted before requests.
- Outside-shift login shows the server start/end times and does not open a session.

## 1.0.2

- Device picker for microphone and speaker, with a sound test.
- Settings audio tab lists real input/output devices.
- Call audio and ringtone follow the selected devices.
