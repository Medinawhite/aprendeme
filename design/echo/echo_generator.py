O='#0E1A05'
T='<text x="{x}" y="99" font-family="JetBrains Mono, monospace" font-size="11" font-weight="600" fill="{c}">{t}</text>'
SCREENS={
 'prompt':T.format(x=53,c="#4ADE80",t="&gt;_"),
 'ok':T.format(x=42,c="#4ADE80",t="200 OK"),
 'err':T.format(x=42,c="#F87171",t="exit 1"),
 'q':T.format(x=57,c="#F5C542",t="?"),
 'star':'<path d="M60 84 l2.6 5.2 5.7 .8 -4.1 4 1 5.7 -5.2 -2.8 -5.2 2.8 1 -5.7 -4.1 -4 5.7 -.8z" fill="#F5C542"></path>',
}
def eyes(kind):
    # whites
    w=f'<circle cx="49" cy="33" r="10" fill="#F4F7EC" stroke="{O}" stroke-width="2.2"></circle><circle cx="71" cy="32" r="11.5" fill="#F4F7EC" stroke="{O}" stroke-width="2.2"></circle>'
    if kind=='normal':   # párpados caídos, mirada de vuelta de todo
        return w+f'<circle cx="51" cy="36" r="1.8" fill="{O}"></circle><circle cx="70" cy="36" r="2.4" fill="{O}"></circle><path d="M38.6 31 C42 26 56 26 59.2 31 Z" fill="#A3E635" stroke="{O}" stroke-width="2.2" stroke-linejoin="round"></path><path d="M59.6 29 C63 23 79 23 82.4 29 Z" fill="#A3E635" stroke="{O}" stroke-width="2.2" stroke-linejoin="round"></path>'
    if kind=='happy':
        return w+f'<circle cx="50" cy="33" r="2.4" fill="{O}"></circle><circle cx="72" cy="32" r="2.8" fill="{O}"></circle><path d="M40 20 q8 -5 15 -1 M64 18 q9 -5 16 0" stroke="{O}" stroke-width="2.2" fill="none" stroke-linecap="round"></path>'
    if kind=='sad':
        return w+f'<circle cx="48" cy="38" r="1.8" fill="{O}"></circle><circle cx="69" cy="38" r="2.4" fill="{O}"></circle><path d="M38.6 33 C42 27 56 27 59.2 33 Z" fill="#A3E635" stroke="{O}" stroke-width="2.2" stroke-linejoin="round"></path><path d="M59.6 31 C63 25 79 25 82.4 31 Z" fill="#A3E635" stroke="{O}" stroke-width="2.2" stroke-linejoin="round"></path><path d="M88 30 q2 4 0 6 q-2 -2 0 -6z" fill="#7FD3FF" stroke="{O}" stroke-width="1.2"></path>'
    if kind=='think':
        return w+f'<circle cx="52" cy="29" r="1.8" fill="{O}"></circle><circle cx="75" cy="28" r="2.4" fill="{O}"></circle><path d="M38.6 31 C42 26 56 26 59.2 31 Z" fill="#A3E635" stroke="{O}" stroke-width="2.2" stroke-linejoin="round"></path><path d="M63 15 q8 -6 17 -1" stroke="{O}" stroke-width="2.2" fill="none" stroke-linecap="round"></path>'
    if kind=='wow':
        return w+f'<circle cx="49" cy="33" r="3.6" fill="{O}"></circle><circle cx="71" cy="32" r="4.2" fill="{O}"></circle><circle cx="50" cy="32" r="1" fill="#FFFFFF"></circle><circle cx="72.5" cy="30.5" r="1.2" fill="#FFFFFF"></circle>'
MOUTH={
 'smirk':f'<path d="M47 52 C54 55 63 55 73 49" stroke="{O}" stroke-width="2.2" fill="none" stroke-linecap="round"></path><path d="M73 49 l2 -1" stroke="{O}" stroke-width="2.2" stroke-linecap="round"></path>',
 'grin':f'<path d="M45 49 C52 60 68 60 76 48 Z" fill="#F4F7EC" stroke="{O}" stroke-width="2.2" stroke-linejoin="round"></path><path d="M46 51 C55 53 66 53 75 50" stroke="{O}" stroke-width="1.6" fill="none"></path>',
 'frown':f'<path d="M49 56 C55 51 64 51 71 55" stroke="{O}" stroke-width="2.2" fill="none" stroke-linecap="round"></path>',
 'flat':f'<path d="M52 53 C58 54 64 53 70 51" stroke="{O}" stroke-width="2.2" fill="none" stroke-linecap="round"></path>',
}
def alien(w,h,label,screen='prompt',eyes_='normal',mouth='smirk',arms='down',tip='#F5C542',tie=False,style='',**kw):
    e=kw.get('eyes',eyes_)
    p=[f'<svg role="img" aria-label="{label}" width="{w}" height="{h}" viewBox="0 0 120 110"{style}>']
    # antenas
    p.append(f'<path d="M50 12 C47 7 43 6 40 2 M70 11 C74 6 78 6 81 1" stroke="#7CB518" stroke-width="2.6" fill="none" stroke-linecap="round"></path><circle cx="40" cy="2.5" r="3.6" fill="{tip}" stroke="{O}" stroke-width="1.8"></circle><circle cx="81" cy="1.5" r="3.6" fill="{tip}" stroke="{O}" stroke-width="1.8"></circle>')
    # sudadera y cuello
    p.append(f'<path d="M30 110 C30 86 40 74 60 74 C80 74 90 86 90 110 Z" fill="#3A4050" stroke="{O}" stroke-width="2.2"></path><path d="M55 62 L55 76 Q60 79 65 76 L65 62 Z" fill="#8FD12A" stroke="{O}" stroke-width="2.2" stroke-linejoin="round"></path><path d="M50 75 q10 8 20 0" stroke="#4A5060" stroke-width="2" fill="none"></path>')
    if arms=='up':
        p.append(f'<path d="M34 90 C26 80 22 70 20 60 M86 90 C94 80 98 70 100 60" stroke="#3A4050" stroke-width="7" fill="none" stroke-linecap="round"></path><circle cx="20" cy="58" r="5" fill="#A3E635" stroke="{O}" stroke-width="1.8"></circle><circle cx="100" cy="58" r="5" fill="#A3E635" stroke="{O}" stroke-width="1.8"></circle>')
    # cabeza alargada e irregular
    p.append(f'<path d="M31 36 C29 18 42 9 60 9 C80 9 93 19 91 36 C90 52 80 63 61 63 C43 63 32 53 31 36 Z" fill="#A3E635" stroke="{O}" stroke-width="2.4"></path>')
    # arrugas de la frente y ojeras
    p.append(f'<path d="M52 16 q6 -2 12 0 M55 20 q4 -1.5 8 0" stroke="#5E8F12" stroke-width="1.6" fill="none" stroke-linecap="round"></path>')
    p.append(eyes(e))
    p.append(f'<path d="M42 44 q6 3 12 0 M63 44 q7 3 15 0" stroke="#5E8F12" stroke-width="1.6" fill="none" stroke-linecap="round"></path>')
    p.append(MOUTH[mouth])
    if tie: p.append(f'<path d="M51 74 L60 80 L56 81 Z M69 74 L60 80 L64 81 Z" fill="#F4F7EC" stroke="{O}" stroke-width="1.2" stroke-linejoin="round"></path><path d="M56.5 76 h7 l-1.5 4 h-4 z" fill="#4C9AFF" stroke="{O}" stroke-width="1.2" stroke-linejoin="round"></path>')
    p.append(f'<rect x="35" y="81" width="50" height="27" rx="4" fill="#12141A" stroke="{O}" stroke-width="2.2"></rect><rect x="35" y="81" width="50" height="27" rx="4" fill="none" stroke="#5E8F12" stroke-width="1"></rect>'+SCREENS[screen])
    if arms=='down':
        p.append(f'<circle cx="35" cy="95" r="5" fill="#A3E635" stroke="{O}" stroke-width="1.8"></circle><circle cx="85" cy="95" r="5" fill="#A3E635" stroke="{O}" stroke-width="1.8"></circle>')
    p.append('</svg>')
    return ''.join(p)
