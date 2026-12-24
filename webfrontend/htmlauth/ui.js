/* Settings page of Miniserver Backup NG */
(function () {
    'use strict';
    const page = document.getElementById('msb'), text = document.getElementById('msb-text').dataset;
    const lang = page.dataset.lang || 'en', suggest = page.dataset.suggest, DAY = 86400;
    const el = id => document.getElementById(id);
    const servers = [...page.querySelectorAll('[data-ms]')].map(e => e.dataset.ms);
    const histories = {};
    let running = false, waiting = 0;

    const fill = (pattern, values) => pattern.replace(/\{(\w+)\}/g, (all, key) => key in values ? values[key] : all);
    const make = (tag, name, content) => { const e = document.createElement(tag); if (name) e.className = name; if (content != null) e.textContent = content; return e; };
    const when = s => new Date(s * 1000).toLocaleString(lang, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const day = s => new Date(s * 1000).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' });
    const bytes = b => {
        const units = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
        while (b >= 1024 && i < 4) { b /= 1024; i++; }
        return b.toLocaleString(lang, { maximumFractionDigits: b < 10 && i ? 1 : 0 }) + ' ' + units[i];
    };

    /* ---- Values ---- */
    // A share or USB drive can be offline. Its entry is missing in the list then,
    // but the stored setting has to survive the next save.
    page.querySelectorAll('select[data-current]').forEach(select => {
        const value = select.dataset.current;
        select.value = value;
        if (select.selectedIndex < 0) {
            const option = make('option', '', /^\//.test(value) ? fill(text.missing, { path: value.replace(/[+~]$/, '') }) : value === '60' ? text.hour : value);
            option.value = value;
            select.append(option);
            select.value = value;
        }
    });
    page.querySelectorAll('input[type=checkbox][data-current]').forEach(box => { box.checked = /^(on|1)$/.test(box.dataset.current); });
    servers.forEach(ms => { const field = el('ms_subdir' + ms); if (field.value === suggest) field.value = ''; });

    const custom = ms => el('finalstorage' + ms).value.endsWith('~');
    const localWorkdir = () => !!el('workdir_path').selectedOptions[0].closest('#localwdp');
    const chosen = id => el(id).selectedOptions[0].textContent.trim();

    function randomName() {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        return Array.from(crypto.getRandomValues(new Uint32Array(10)), n => chars[n % chars.length]).join('');
    }

    function arrange() {
        el('local_wdp_div').hidden = localWorkdir();
        // The plugin empties this folder, so it must never be the root of a share
        if (localWorkdir()) el('workdir_path_subdir').value = '';
        else if (!el('workdir_path_subdir').value.trim()) el('workdir_path_subdir').value = randomName();
        el('email_recipient_div').hidden = el('msbackup_use_emails').value === 'off';
        servers.forEach(ms => {
            const daily = +el('backup_interval' + ms).value >= 1440, time = el('backup_schedule_time' + ms).value;
            el('ms_subdir_div_backup_schedule_time' + ms).hidden = !daily;
            el('ms_subdir_div_backup_compression' + ms).hidden = el('file_format' + ms).value !== '7z';
            el('ms_subdir_div' + ms).hidden = !custom(ms);
            for (const option of el('finalstorage' + ms).options) {
                if (!option.value.endsWith('~')) continue;
                option.dataset.label = option.dataset.label || option.textContent;
                option.textContent = option.dataset.label.replace(suggest, () => el('ms_subdir' + ms).value || suggest);
            }
            el('plan' + ms).textContent = fill(text.plan, {
                interval: chosen('backup_interval' + ms), time: daily && time !== '-1' ? fill(text.planTime, { time: time }) : '',
                format: chosen('file_format' + ms), keep: chosen('backups_to_keep' + ms)
            });
        });
    }

    /* ---- Saving ---- */
    let timer, busy = false, again = false, failed = '';

    function toast(message, bad) {
        const box = el('msb-toast');
        clearTimeout(toast.timer);
        box.textContent = message;
        box.classList.toggle('msb-bad', !!bad);
        box.hidden = false;
        if (!bad) toast.timer = setTimeout(() => { box.hidden = true; }, 2500);
    }

    // The answer of ajax_config_handler.php calls this function
    window.show_error = message => { failed = String(message).replace(/<[^>]*>/g, ' '); };

    function valid(id, required) {
        const field = el(id), rule = field.dataset.validationRule;
        const pattern = window.validate_convert_rule ? window.validate_convert_rule('#' + id, rule) : rule;
        const ok = required && !field.value.trim() ? false : /^special:/.test(pattern) || new RegExp(pattern).test(field.value);
        field.classList.toggle('msb-wrong', !ok);
        field.setAttribute('aria-invalid', !ok);
        el('error-' + id).hidden = ok;
        if (!ok && field.closest('details')) field.closest('details').open = true;
        return ok;
    }

    function collect() {
        const data = { random_sleep: el('random_sleep').value };
        let ok = true;
        ['msbackup_use', 'msbackup_use_notify'].forEach(id => { data[id] = el(id).checked ? 'on' : 'off'; });
        data.msbackup_use_emails = el('msbackup_use_emails').value;
        if (data.msbackup_use_emails !== 'off') {
            ok = valid('email_recipient', true) && ok;
            data.email_recipient = el('email_recipient').value;
        }
        data.workdir_path = el('workdir_path').value;
        ok = valid('workdir_path_subdir') && ok;
        data.workdir_path_subdir = el('workdir_path_subdir').value;
        servers.forEach(ms => {
            ['backup_interval', 'backup_schedule_time', 'file_format', 'compression', 'backups_to_keep', 'finalstorage'].forEach(name => { data[name + ms] = el(name + ms).value; });
            if (custom(ms)) ok = valid('ms_subdir' + ms, true) && ok;
            data['ms_subdir' + ms] = custom(ms) ? el('ms_subdir' + ms).value : '';
        });
        return ok ? data : null;
    }

    function save(quiet) {
        clearTimeout(timer);
        if (busy) { again = true; return; }
        const data = collect();
        if (!data) { toast(text.check, true); return; }
        busy = true;
        failed = '';
        if (!quiet) toast(text.saving);
        $.ajax({ url: page.dataset.path + 'ajax_config_handler.php', type: 'POST', data: data, dataType: 'text' }).done(answer => {
            // Answers with JavaScript, or with a plain text if it had to stop
            try { (0, eval)(answer); } catch (e) { failed = failed || answer.replace(/<[^>]*>/g, ' ').slice(0, 300); }
        }).fail(request => { failed = text.saveError + ' (' + request.status + ')'; }).always(() => {
            busy = false;
            if (failed) toast(failed, true); else if (!quiet) toast(text.saved);
            if (again) { again = false; save(quiet); return; }
            servers.forEach(load);
            space();
        });
    }

    page.addEventListener('change', event => {
        if (event.target.matches('[data-loglevel]')) {
            $.post('/admin/system/ajax/ajax-config-handler.cgi', { action: 'plugin-loglevel', value: event.target.value, pluginmd5: page.dataset.md5 })
                .done(() => toast(text.saved)).fail(() => toast(text.saveError, true));
        }
        if (!event.target.matches('.to_save')) return;
        arrange();
        servers.forEach(state);
        buttons();
        clearTimeout(timer);
        timer = setTimeout(save, 400);
    });

    function space() {
        fetch(page.dataset.path + 'free.php', { cache: 'no-store' }).then(r => r.text()).then(kb => { el('workdir_free_space').textContent = +kb > 1 ? bytes(kb * 1024) : '?'; }).catch(() => { });
    }

    /* ---- State and history of a Miniserver ---- */
    function load(ms) {
        return fetch('history.cgi?ms=' + ms, { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(data => {
            if (!data) return;
            histories[ms] = data;
            state(ms);
            draw(ms);
        }).catch(() => { });
    }

    const late = h => h.due && h.now > h.due + 7200 && h.last;

    function state(ms) {
        const h = histories[ms], next = el('next_save' + ms);
        if (!h) return;
        const interval = +el('backup_interval' + ms).value, on = el('msbackup_use').checked;
        let message, level = '';
        if (!on) { message = text.off; level = 'warn'; }
        else if (interval < 0) message = text.excluded;
        else if (h.error) { message = fill(h.retry && interval > 0 ? text.retry : text.failed, { time: when(h.error), retry: h.retry && when(h.retry) }); level = 'bad'; }
        else if (interval === 0) message = text.manual;
        else if (late(h)) { message = fill(text.overdue, { time: when(h.due) }); level = 'warn'; }
        else if (h.due) message = h.due <= h.now ? text.soon : fill(text.next, { time: when(h.due) });
        else return;
        next.textContent = message;
        next.className = level && 'msb-' + level;
        el('last_save' + ms).textContent = h.last ? when(h.last) : text.never;
    }

    // Labels for the time axis: the finest step that leaves enough room
    function ticks(from, to, most) {
        const start = new Date(from * 1000), found = [];
        for (const [unit, step] of [['d', 1], ['d', 2], ['d', 7], ['d', 14], ['m', 1], ['m', 2], ['m', 3], ['m', 6], ['m', 12], ['m', 24]]) {
            found.length = 0;
            const at = unit === 'd' ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1) : new Date(start.getFullYear(), Math.ceil((start.getMonth() + 1) / step) * step, 1);
            while (at / 1000 < to) {
                found.push({ time: at / 1000, label: at.toLocaleDateString(lang, unit === 'd' ? { day: 'numeric', month: 'short' } : at.getMonth() ? { month: 'short' } : { month: 'short', year: 'numeric' }) });
                if (unit === 'd') at.setDate(at.getDate() + step); else at.setMonth(at.getMonth() + step);
            }
            if (found.length <= most) break;
        }
        return found;
    }

    function draw(ms) {
        const h = histories[ms], strip = el('strip' + ms), read = el('read' + ms), files = h.files;
        strip.hidden = !files.length;
        if (!files.length) { read.textContent = h.storage === 'unreadable' ? text.unreadable : text.empty; return; }

        const width = strip.clientWidth || 800, planned = h.interval > 0 && el('msbackup_use').checked && !late(h) && Math.max(h.due, h.retry || 0);
        const steps = files.slice(1).map((f, i) => f.time - files[i].time), median = [...steps].sort((a, b) => a - b)[steps.length >> 1] || h.interval * 60 || 7 * DAY;
        const to = Math.max(h.now, planned || 0), from = Math.min(files[0].time, to - 4 * median), span = to - from;
        const edge = 8, x = time => edge + (time - from) / span * (width - 2 * edge);
        const bar = Math.max(2, Math.min(14, median / span * width * .6)), most = Math.max(...files.map(f => f.size || 0));
        const details = f => (f.size == null ? when(f.time) : fill(text.backup, { time: when(f.time), size: bytes(f.size) })) + (f.version ? ', ' + fill(text.version, { version: f.version }) : '');
        let summary = files.length === 1 ? text.countOne + ', ' + details(files[0]) : fill(text.count, { count: files.length, first: day(files[0].time) });

        const plot = make('div', 'msb-plot');
        const place = (e, time, size) => { e.style.left = x(time) + 'px'; if (size) e.style.width = size + 'px'; plot.append(e); return e; };
        ticks(from, to, Math.floor(width / 84)).forEach(t => { if (x(t.time) < width - 58) place(make('span', 'msb-tick', t.label), t.time); });

        // Stretches without a backup, compared with the present interval
        const limit = Math.max(2 * h.interval * 60, 2 * median);
        if (h.interval > 0) files.forEach((f, i) => {
            const end = i + 1 < files.length ? files[i + 1].time : late(h) ? h.now : f.time;
            if (end - f.time <= limit) return;
            const left = x(f.time) + bar / 2 + 3, right = x(end) - bar / 2 - 3, label = fill(text.gap, { days: Math.round((end - f.time) / DAY) });
            if (right - left < 4) return;
            const fits = right - left > label.length * 7.5, gap = make('div', 'msb-gap', fits ? label : '');
            if (!fits) summary += ', ' + label;
            gap.title = label;
            gap.style.left = left + 'px';
            gap.style.width = right - left + 'px';
            plot.append(gap);
        });
        const bars = files.map(f => {
            const e = place(make('i', 'msb-bar'), f.time, bar);
            e.style.height = (f.size && most ? Math.max(4, f.size / most * 100) : 100) + '%';
            return e;
        });
        if (planned) place(make('i', 'msb-bar msb-plan'), planned, bar);

        strip.replaceChildren(plot);
        strip.tabIndex = 0;
        strip.setAttribute('role', 'img');
        strip.setAttribute('aria-label', summary);
        read.textContent = summary;
        let current = -1;
        const show = i => {
            if (bars[current]) bars[current].classList.remove('msb-now');
            current = i;
            if (i === files.length) read.textContent = fill(text.planned, { time: when(planned) });
            else if (i < 0) read.textContent = summary;
            else { bars[i].classList.add('msb-now'); read.textContent = details(files[i]); }
        };
        const spots = files.map(f => x(f.time)).concat(planned ? x(planned) : []);
        strip.onpointermove = strip.onpointerdown = event => {
            const at = event.clientX - strip.getBoundingClientRect().left;
            const nearest = spots.reduce((best, s, i) => Math.abs(s - at) < Math.abs(spots[best] - at) ? i : best, 0);
            show(Math.abs(spots[nearest] - at) < 24 ? nearest : -1);
        };
        strip.onpointerleave = event => { if (event.pointerType !== 'touch') show(-1); };
        strip.onblur = () => show(-1);
        strip.onkeydown = event => {
            const last = spots.length - 1, to = { ArrowLeft: current < 0 ? files.length - 1 : Math.max(0, current - 1), ArrowRight: current < 0 ? 0 : Math.min(last, current + 1), Home: 0, End: last }[event.key];
            if (to === undefined) return;
            event.preventDefault();
            show(to);
        };
    }

    /* ---- Running backup ---- */
    function buttons() {
        const on = el('msbackup_use').checked;
        page.querySelectorAll('[data-backup]').forEach(b => {
            const ms = +b.dataset.backup;
            b.disabled = !on || running || waiting > Date.now() || (ms ? +el('backup_interval' + ms).value < 0 : servers.every(s => +el('backup_interval' + s).value < 0));
        });
    }

    function progress(message) {
        const share = /(\d{1,3})\s*%/.exec(message || '');
        el('msb-run').hidden = !message;
        el('msb-run-text').textContent = message || '';
        if (share) el('msb-run-bar').value = Math.min(100, share[1]); else el('msb-run-bar').removeAttribute('value');
    }

    function check() {
        return fetch(page.dataset.state, { cache: 'no-store' }).then(r => r.ok ? r.text() : '').then(message => {
            message = message.replace(/<[^>]*>/g, ' ').trim();
            if (message.length > 1) { running = true; waiting = 0; progress(message); }
            else if (message === '-') {
                if (running) { running = false; servers.forEach(load); notifications(); space(); }
                if (waiting < Date.now()) progress('');
            }
            buttons();
        }).catch(() => { });
    }

    page.addEventListener('click', event => {
        const button = event.target.closest('[data-backup]');
        if (!button || button.disabled) return;
        // It takes a moment until the backup reports its state
        waiting = Date.now() + 20000;
        progress(text.wait);
        buttons();
        $.get('./index.cgi?do=backup' + (+button.dataset.backup ? '&which=' + button.dataset.backup : '')).fail(() => { waiting = 0; }).always(check);
    });

    function notifications() {
        if ($('#notifdeleteall').attr('deleting') == 1) return;
        $.get(page.dataset.path + 'get_notifications.php', { package: page.dataset.plugin, name: page.dataset.name }).done(html => { $('#notifblock').html(html).trigger('create'); });
    }

    /* ---- File browser, loaded when it is opened for the first time ---- */
    let finder;
    el('msb-files').addEventListener('toggle', event => {
        if (!event.target.open || finder) return;
        finder = true;
        const path = page.dataset.path, script = file => new Promise((done, fail) => { $.ajax({ url: path + file, dataType: 'script', cache: true }).done(done).fail(fail); });
        ['style.css', 'css/elfinder.min.css', 'css/theme.css'].forEach(file => { const link = make('link'); link.rel = 'stylesheet'; link.href = path + file; document.head.append(link); });
        script('js/jquery-ui.min.js').then(() => script('js/elfinder.min.js')).then(() => script('js/i18n/elfinder.' + lang + '.js').catch(() => { })).then(() => {
            $('#elfinder').elfinder({ defaultView: 'list', width: '100%', sort: 'nameDirsFirst', sortDirect: 'desc', url: path + 'php/connector.minimal.php', lang: lang });
            setInterval(() => { if (event.target.open && !document.hidden) $('#elfinder').elfinder('instance').exec('reload'); }, 30000);
        }).catch(() => { finder = false; toast(text.filesError, true); });
    });

    // The width also changes when the page gets a scrollbar
    const widths = {}, observer = new ResizeObserver(entries => entries.forEach(entry => {
        const ms = entry.target.id.replace('strip', ''), width = Math.round(entry.contentRect.width);
        if (width && widths[ms] !== width && histories[ms]) { widths[ms] = width; draw(ms); }
    }));
    servers.forEach(ms => observer.observe(el('strip' + ms)));

    arrange();
    buttons();
    check();
    // Stores the defaults for new Miniservers, as the page always did when it was opened
    save(true);
    setInterval(check, 2500);
    setInterval(notifications, 15000);
    setInterval(() => servers.forEach(load), 300000);
})();
