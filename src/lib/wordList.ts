/**
 * T10c-a — the bundled five-letter dictionary.
 *
 * A word puzzle is only playable in the air if the words travel with the app, so
 * this is plain data inside the JS bundle: no fetch, no service, no permission.
 * It holds 1964 common five-letter English words (about 13 KB of source),
 * ordered by real-world frequency before being cut, so the rarest entries never
 * become the answer to a quiet flight. Both the daily answer and the "is this a
 * word?" check read this one list, so the traveller can never be asked to guess
 * something the app itself would reject.
 *
 * A handful of crude, medical and proper-noun entries were dropped on purpose:
 * this is a magazine puzzle, not a dictionary dump. Keep the list lower-case,
 * five letters and duplicate-free — `e2e/word-puzzle.spec.ts` asserts all three.
 *
 * One whitespace-separated string: splitting at runtime is a single pass and the
 * file stays diff-friendly when a word is added or removed.
 */

const WORDS = `
aback abate abbey abbot abhor abide abode abort about above abuse abyss
acorn actor acute adage adapt adept admit adopt adore adorn adult afire
afoot after again agent agile aging agony agree ahead aisle alarm album
alert algae alibi alien align alike alive alley allow alloy aloft alone
along aloof aloud alpha altar alter amaze amber amend amiss among ample
amuse angel anger angle angry angst anime ankle annex annoy anvil aorta
apart apple apply apron aptly arbor arena argue arise armor aroma arose
array arrow arson artsy ascot aside askew asset atone attic audio audit
augur aunty avail avert avian avoid await awake award aware awash awful
awoke azure bacon badge badly bagel baggy baker balmy banal banjo barge
baron basic basil basin basis baste batch bathe baton batty bayou beach
beady beard beast beech beefy began begat beget begin begun being belch
belle belly below bench beret berry berth beset betel bicep biddy bigot
bilge binge bingo birch birth bison bitty black blade blame bland blank
blare blast blaze bleak bleat bleed bleep blend bless blimp blind blink
bliss blitz block bloke blond blood bloom blown bluff blunt blurt blush
board boast bobby boney bongo bonus boost booth booty borne bosom bossy
bough bound bowel boxer brace braid brain brake brand brash brass brave
bravo brawl brawn bread break breed briar bribe brick bride brief brine
bring brink brisk broad broke brood brook broom broth brown brunt brush
brute buddy budge buggy bugle build built bulge bulky bully bunch bunny
burly burnt burst bushy butch buyer cabal cabby cabin cable cache caddy
cadet cagey camel cameo canal candy canoe canon caper carat cargo carol
carry carve caste catch cater catty cause cease cedar cello chaff chain
chair chalk champ chant chaos chard charm chart chase chasm cheap cheat
check cheek cheer chess chest chick chief child chili chill chime chirp
chock choir choke chord chore chose chuck chump chunk churn chute cider
cigar cinch circa civic civil clack claim clamp clang clank clash clasp
class clean clear cleft clerk click cliff climb cling clink cloak clock
clone close cloth cloud clout clove clown cluck clump clung coach coast
cobra cocoa colon color comet comfy comic comma conch condo coral corny
couch cough could count coupe court coven cover covet cower crack craft
cramp crane crank crash crass crate crave crawl craze crazy creak cream
credo creed creek creep creme crepe crept crest crick cried crier crime
crimp crisp croak crock crone crook cross crowd crown crude cruel crumb
crump crush crust crypt cubic cumin curly curry curse curve curvy cutie
cyber cycle cynic daddy daily dairy daisy dance dandy dealt death debit
debut decay decor decoy defer deity delay delta delve demon denim dense
depot depth derby deter detox deuce devil diary dicey digit dilly diner
dingo dingy dirty disco ditch ditto ditty diver dizzy dodge dodgy dogma
doing dolly donor donut dopey doubt dough dowry dozen draft drain drake
drama drank drape drawn dread dream dress dried drier drift drill drink
drive droll drone drool drove drown druid drunk dryer duchy dummy dumpy
dunce dusty duvet dwarf dwell dying eager eagle early earth easel eaten
eater ebony edict eerie eight eject elbow elder elect elite elope elude
email ember emcee empty enact enema enemy enjoy enter entry envoy epoch
equal equip erase erect error erupt essay ester ether ethic evade event
every evict evoke exact excel exert exile exist expel extra fable facet
faint fairy faith false fancy farce fatal fatty fault fauna favor feast
feign felon femme femur fence feral ferry fetal fetch fetus fever fewer
fiber field fiend fiery fifth fifty fight filet filly filth final finch
finer first fishy fixer fizzy fjord flack flail flair flake flaky flame
flank flare flash flask fleck fleet flesh flick flier fling flint flirt
float flock flood floor flora floss flour flown fluff fluid fluke flung
flunk flush flute flyer focal focus foggy folly force forge forgo forte
forth forty forum found foyer frail frame frank fraud freak freed freer
fresh friar fried frisk frock frond front frost froth frown froze fruit
fudge fugue fully fungi funky funny furry fussy fuzzy gamer gamma gassy
gaudy gauge gaunt gauze gavel gecko geeky geese genie genre ghost ghoul
giant giddy girly girth given giver glade gland glare glass glaze gleam
glide glint gloat globe gloom glory gloss glove gnome godly going golem
golly goner goody gooey goofy goose gorge gouge gourd grace grade graft
grail grain grand grant grape graph grasp grass grate grave gravy graze
great greed green greet grief grill grime grimy grind gripe groan groin
groom grope gross group grout grove growl grown gruel gruff grunt guard
guava guess guest guide guild guile guilt guise gully gumbo gummy guppy
gusto gypsy habit hairy handy happy hardy harem harpy harry harsh haste
hasty hatch hater haunt haute haven havoc hazel heady heard heart heath
heave heavy hedge hefty heist helix hello hence heron hilly hinge hippo
hippy hitch hoard hobby hoist holly homer honey honor horde horny horse
hotel hound house hovel hover howdy human humid humor humph hunch hunky
hurry husky hutch hydro hyena hyper icing ideal idiot igloo image imply
inane inbox incur index inept inert infer inlet inner input inter intro
irate irony issue itchy ivory jaunt jazzy jelly jerky jetty jewel jiffy
joint joker jolly joust judge juice juicy jumbo jumpy junta juror kappa
karma kayak kebab khaki kinky kiosk kitty knack knave kneel knelt knife
knock knoll known koala krill label labor laden ladle lager lance lanky
lapel lapse large larva lasso latch later latte laugh layer leach leafy
leaky leapt learn lease leash least leave ledge leech leery lefty legal
leggy lemon lemur level lever libel liege light lilac limbo limit linen
liner lingo liver livid llama lobby local lodge lofty logic login loopy
loose lorry loser louse lousy lover lower lowly loyal lucid lucky lumen
lumpy lunar lunch lunge lurch lurid lusty lying lymph lyric macho madam
madly magic magma maize major maker mambo mamma manga mango mangy mania
manic manly manor maple march marry marsh mason masse match matey mauve
maxim maybe mayor meant meaty medal media medic melon mercy merge merit
merry metal meter metro micro midge midst might milky mimic mince miner
minor minty minus mirth miser mocha model modem mogul moist molar moldy
money month moody moose moral morph motel motif motor motto mound mount
mourn mouse mouth mover movie mower mucky mucus muddy mulch mummy munch
mural murky mushy music musty myrrh nadir naive nanny nasal nasty naval
navel needy neigh nerdy nerve never newer newly nicer niche niece night
ninja ninny ninth noble nobly noise noisy nomad noose north nosey notch
novel nudge nurse nutty nylon nymph obese occur ocean oddly offer often
olden older olive omega onion onset opera opium optic orbit order organ
other otter ought ounce outdo outer ovary overt owing owner oxide ozone
paddy pagan paint palsy panel panic pansy papal paper parka parry party
pasta paste pasty patch patio patty pause peace peach pearl pecan pedal
penal pence penny perch peril perky pesky pesto petal petty phase phone
phony photo piano picky piece piety piggy pilot pinch piney pinky pinto
piper pitch pivot pixel pixie pizza place plaid plain plait plane plank
plant plate plaza plead pluck plumb plume plump plush point poise poker
polar polka pooch poppy porch poser posse pouch pound pouty power prank
prawn press price prick pride pried prime primo print prior prism privy
prize probe prone proof prose proud prove prowl proxy prude prune psalm
pudgy puffy pulse punch pupil puppy puree purer purge purse pushy putty
pygmy quack quail quake quark quart queen queer quell query quest queue
quick quiet quill quilt quirk quite quota quote rabbi rabid racer radar
radio rainy raise rajah rally ramen ranch randy range rapid rarer raspy
ratio ratty raven razor reach react ready realm rebar rebel rebus recap
refer regal rehab reign relax relay relic remit renal renew repay repel
reply rerun reset resin retro revel revue rhino rhyme rider ridge rifle
right rigid rigor rinse ripen risen riser risky rival river roach roast
robin robot rocky rodeo rogue roomy roost rotor rouge rough round rouse
route rover rowdy royal ruddy rugby ruler rumba rumor rupee rural rusty
sadly safer saint salad salon salsa salty salve salvo sandy sappy sassy
satin sauce saucy sauna savor savvy scale scalp scaly scamp scare scarf
scary scene scent scoff scold scone scoop scope score scorn scour scout
scowl scram scrap screw scrub scuba sedan seedy segue seize sense serum
serve setup seven sever sewer shack shade shady shaft shake shaky shale
shall shalt shame shank shape shard share shark sharp shave shawl shear
sheen sheep sheer sheet sheik shelf shell shift shine shiny shire shirk
shirt shoal shock shone shook shoot shore short shout shove shown showy
shrew shrub shrug shunt shush siege sieve sight sigma silky silly since
siren sixth sixty skate skier skiff skill skimp skirt skull skunk slack
slain slang slant slash slate sleek sleep sleet slept slice slick slide
slime slimy sling slink slope sloth slump slung slurp slush smack small
smart smash smear smell smelt smile smirk smite smith smock smoke smoky
snack snail snake snare snarl sneak sneer snide sniff snipe snoop snore
snort snout snowy snuck snuff soapy sober soggy solar solid solve sonar
sonic sorry sound south space spade spank spare spark spasm spawn speak
spear speck speed spell spelt spend spent spice spicy spied spiel spike
spiky spill spilt spine spire spite splat split spoil spoke spook spool
spoon sport spout spray spree spunk spurt squad squat stack staff stage
stain stair stake stale stalk stall stamp stand stank stare stark start
stash state stave stead steak steal steam steed steel steep steer stein
stern stick stiff still sting stink stint stock stoic stoke stole stomp
stone stony stood stool stoop store stork storm story stout stove strap
straw stray strip strut stuck study stuff stump stung stunk stunt style
suave sugar suing suite sulky sully sunny super surge surly sushi swami
swamp swarm swear sweat sweep sweet swell swept swift swill swine swing
swirl swish swoon swoop sword swore sworn swung synod syrup tabby table
taboo tacky taffy taint taken taker tally talon tamer tango tangy tardy
tarot taste tasty taunt tawny teach tease teddy teeth tempo tenor tense
tenth terra testy thank theft their theme there these theta thick thief
thigh thing think third thong thorn those three threw throw thumb thump
thyme tiara tibia tidal tiger tight timer timid tipsy titan title toast
today toddy token tonic tooth topaz topic torch torso total totem touch
tough towel tower toxic toxin trace track tract trade trail train trait
tramp trash tread treat trend triad trial tribe trick tried tripe trite
troll troop trout trove truce truck truer truly trump trunk truss trust
truth tryst tulip tumor tunic turbo tutor tweak tweed tweet twice twine
twirl twist tying ulcer ultra uncle uncut under undue unfit unify union
unite unity untie until unwed unzip upper upset urban usage usher using
usual usurp utter vague valet valid valor value valve vapor vault vegan
venom venue verge verse vicar video vigil vigor villa vinyl viola viper
viral virus visit visor vista vital vivid vixen vocal vodka vogue voice
voila voter vouch vowel vying wacky wafer wager wagon waist waive waltz
waste watch water waver weary weave wedge weigh weird whack whale wharf
wheat wheel where which whiff while whine whiny whirl whisk white whole
whoop whose widen wider widow width wield wight wimpy winch windy wiser
witch witty woken woman women woody wooly woozy wordy world worry worse
worst worth would wound woven wrath wreak wreck wring wrist write wrong
wrote yacht yearn yeast yield young youth zebra
`;

/** Every bundled word, lower-case, five letters, no duplicates. */
export const WORD_LIST: readonly string[] = WORDS.trim().split(/\s+/);

/** How many words the dictionary carries — asserted by `e2e/word-puzzle.spec.ts`. */
export const WORD_LIST_SIZE = WORD_LIST.length;

/** Membership checks for guess validation (built once, not per keystroke). */
export const WORD_SET: ReadonlySet<string> = new Set(WORD_LIST);
