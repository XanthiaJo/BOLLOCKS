// English irregular-form groups for FTS query expansion.
//
// The porter stemmer behind the FTS5 shadows covers every REGULAR
// inflection (walk/walks/walked/walking → 'walk'), so this table only
// lists forms a stemmer cannot reach: preterites and past participles
// that break the pattern (fell, eaten, went), the UK '-t' variant
// endings (dreamt, spelt, burnt — porter leaves them distinct), a few
// irregular plurals and comparatives.
//
// Each group holds every DISTINCT stem the lemma produces — regular
// forms are covered implicitly once the base is in the query ('fall'
// already matches 'falls'/'falling'), so only irregular extras are
// listed alongside it. A term's query clause expands to the whole
// group OR'd: ("fell" OR "fall" OR "fallen").
const GROUPS = [
    // Auxiliary/modal verbs.
    ['be', 'am', 'is', 'are', 'was', 'were', 'been', 'being'],
    ['have', 'has', 'had'], ['do', 'does', 'did', 'done'],
    ['can', 'could'], ['will', 'would'], ['shall', 'should'],
    ['may', 'might'], ['must'], ['ought'],
    // Ablaut & suppletive verbs.
    ['go', 'went', 'gone'], ['come', 'came'], ['take', 'took', 'taken'],
    ['get', 'got', 'gotten'], ['see', 'saw', 'seen'],
    ['know', 'knew', 'known'], ['give', 'gave', 'given'],
    ['find', 'found'], ['think', 'thought'], ['tell', 'told'],
    ['become', 'became'], ['show', 'showed', 'shown'],
    ['leave', 'left'], ['feel', 'felt'], ['bring', 'brought'],
    ['begin', 'began', 'begun'], ['keep', 'kept'], ['hold', 'held'],
    ['write', 'wrote', 'written'], ['stand', 'stood'], ['hear', 'heard'],
    ['mean', 'meant'], ['meet', 'met'], ['run', 'ran'], ['pay', 'paid'],
    ['sit', 'sat'], ['speak', 'spoke', 'spoken'], ['lie', 'lay', 'lain'],
    ['lead', 'led'], ['grow', 'grew', 'grown'], ['lose', 'lost'],
    ['fall', 'fell', 'fallen'], ['send', 'sent'], ['build', 'built'],
    ['understand', 'understood'], ['draw', 'drew', 'drawn'],
    ['break', 'broke', 'broken'], ['spend', 'spent'],
    ['rise', 'rose', 'risen'], ['drive', 'drove', 'driven'],
    ['buy', 'bought'], ['wear', 'wore', 'worn'], ['choose', 'chose', 'chosen'],
    ['seek', 'sought'], ['throw', 'threw', 'thrown'], ['catch', 'caught'],
    ['deal', 'dealt'], ['win', 'won'], ['forget', 'forgot', 'forgotten'],
    ['lay', 'laid'], ['eat', 'ate', 'eaten'], ['teach', 'taught'],
    ['sell', 'sold'], ['fight', 'fought'], ['fly', 'flew', 'flown'],
    ['sing', 'sang', 'sung'], ['drink', 'drank', 'drunk'],
    ['swim', 'swam', 'swum'], ['ring', 'rang', 'rung'],
    ['shake', 'shook', 'shaken'], ['steal', 'stole', 'stolen'],
    ['tear', 'tore', 'torn'], ['wake', 'woke', 'woken'],
    ['blow', 'blew', 'blown'], ['hide', 'hid', 'hidden'],
    ['ride', 'rode', 'ridden'], ['freeze', 'froze', 'frozen'],
    ['shoot', 'shot'], ['sink', 'sank', 'sunk'], ['dig', 'dug'],
    ['stick', 'stuck'], ['strike', 'struck'], ['swing', 'swung'],
    ['bend', 'bent'], ['bleed', 'bled'], ['feed', 'fed'],
    ['bite', 'bit', 'bitten'], ['hang', 'hung'], ['light', 'lit'],
    ['spit', 'spat'], ['speed', 'sped'], ['sleep', 'slept'],
    ['sweep', 'swept'], ['weep', 'wept'], ['creep', 'crept'],
    ['say', 'said'], ['make', 'made'],
    ['bear', 'bore', 'born', 'borne'], ['bind', 'bound'],
    ['cling', 'clung'], ['dive', 'dove'], ['forbid', 'forbade', 'forbidden'],
    ['forgive', 'forgave', 'forgiven'], ['grind', 'ground'],
    ['lend', 'lent'], ['mistake', 'mistook', 'mistaken'],
    ['overcome', 'overcame'], ['overhear', 'overheard'],
    ['shed'], ['shrink', 'shrank', 'shrunk'], ['slide', 'slid'],
    ['spin', 'spun'], ['spring', 'sprang', 'sprung'],
    ['stink', 'stank', 'stunk'], ['sting', 'stung'],
    ['stride', 'strode', 'stridden'], ['swear', 'swore', 'sworn'],
    ['tread', 'trod', 'trodden'], ['undergo', 'underwent', 'undergone'],
    ['undertake', 'undertook', 'undertaken'], ['weave', 'wove', 'woven'],
    ['wind', 'wound'], ['withdraw', 'withdrew', 'withdrawn'],
    ['withstand', 'withstood'], ['wring', 'wrung'],
    // '-t' variant endings — porter keeps 'dreamt' apart from 'dreamed'.
    ['dream', 'dreamt'], ['learn', 'learnt'], ['burn', 'burnt'],
    ['spell', 'spelt'], ['spill', 'spilt'], ['smell', 'smelt'],
    ['spoil', 'spoilt'], ['kneel', 'knelt'], ['leap', 'leapt'],
    ['lean', 'leant'], ['dwell', 'dwelt'],
    // Irregular plurals.
    ['child', 'children'], ['person', 'people'], ['man', 'men'],
    ['woman', 'women'], ['foot', 'feet'], ['tooth', 'teeth'],
    ['mouse', 'mice'], ['goose', 'geese'], ['ox', 'oxen'],
    ['life', 'lives'], ['knife', 'knives'], ['wife', 'wives'],
    ['leaf', 'leaves'], ['wolf', 'wolves'], ['half', 'halves'],
    ['loaf', 'loaves'], ['thief', 'thieves'],
    // Comparatives/superlatives.
    ['good', 'well', 'better', 'best'], ['bad', 'worse', 'worst'],
    ['far', 'further', 'furthest', 'farther', 'farthest'],
    ['little', 'less', 'least'], ['many', 'much', 'more', 'most'],
];

// form → every form in its group (polysemy is fine — a direction 'left'
// also expanding to leave-forms only over-recalls, and recall is the
// point of search).
const EXPAND = new Map();
for (const g of GROUPS)
    for (const w of g) EXPAND.set(w, g);

/** Every word-form a query term should also match (itself included). */
export const termVariants = w => EXPAND.get(w) || [w];

/** FTS5 MATCH clause: each term expanded to its group, groups joined by op. */
export const ftsClause = (terms, op) => terms.map(t => {
    const vs = termVariants(t).map(v => `"${v}"`);
    return vs.length > 1 ? `(${vs.join(' OR ')})` : vs[0];
}).join(op);

/** Regexp-literal escape for a trigger word. */
export const escapeRe = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Word-boundary hit — 'cat' hits 'cats' (optional s), not 'scat'. */
export const wordHit = (hay, w) => new RegExp('\\b' + escapeRe(w) + 's?\\b').test(hay);
