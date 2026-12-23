/**
 * Friendly content names, such as "humble-dolphin", used as the artifact's
 * subdomain on the content domain (DESIGN.md, "Viewing an artifact").
 *
 * They are not secret: a name gives nothing without a signed token. They must
 * never be reused, because the subdomain is the browser origin, and a new
 * artifact on an old name would inherit its storage. The unique content_id
 * column, whose rows are only ever soft-deleted, enforces that.
 *
 * Words are short, plain, and chosen so no pair reads badly.
 */

export const ADJECTIVES = [
  "agile", "alert", "amber", "ample", "artful", "autumn", "azure", "balmy", "bashful", "beaming",
  "blissful", "blithe", "bold", "bonny", "bouncy", "brainy", "brave", "breezy", "bright", "brisk",
  "bubbly", "buoyant", "calm", "candid", "carefree", "cheerful", "cheery", "chipper", "civil", "clever",
  "cloudy", "coral", "cosmic", "cozy", "crafty", "crisp", "curious", "dainty", "dandy", "dapper",
  "daring", "dazzling", "dewy", "dreamy", "dusky", "eager", "earnest", "easy", "elated", "elegant",
  "ember", "epic", "fancy", "fearless", "festive", "fiery", "fluffy", "fond", "frank", "fresh",
  "friendly", "frosty", "fuzzy", "gallant", "gentle", "giddy", "gleaming", "glossy", "golden", "graceful",
  "grand", "groovy", "gusty", "happy", "hardy", "hazy", "hearty", "helpful", "honest", "hopeful",
  "humble", "icy", "jade", "jaunty", "jazzy", "jolly", "jovial", "joyful", "jumpy", "keen",
  "kind", "kindly", "lavish", "leafy", "lively", "lofty", "loyal", "lucid", "lucky", "lunar",
  "lush", "mellow", "merry", "mighty", "mild", "minty", "mirthful", "misty", "modest", "mossy",
  "neat", "nifty", "nimble", "nippy", "noble", "oaken", "opal", "patient", "peachy", "pearly",
  "pebbly", "peppy", "perky", "placid", "playful", "plucky", "plush", "polite", "proud", "quaint",
  "quick", "quiet", "quirky", "radiant", "rainy", "rapid", "regal", "rosy", "royal", "ruby",
  "rustic", "sage", "sandy", "savvy", "scenic", "serene", "shiny", "silky", "silver", "sleepy",
  "smiley", "smooth", "snappy", "snowy", "snug", "solar", "sparkly", "speedy", "sprightly", "spry",
  "starry", "steady", "stellar", "stormy", "sturdy", "sugary", "sunny", "super", "swift", "tangy",
  "thrifty", "tidy", "tiny", "toasty", "tranquil", "tropical", "trusty", "tufty", "twinkly", "upbeat",
  "vast", "velvet", "verdant", "vivid", "wandering", "warm", "wavy", "whimsical", "wiggly", "windy",
  "wise", "witty", "wobbly", "wondrous", "woolly", "zany", "zealous", "zesty", "zippy",
] as const;

export const NOUNS = [
  "aardvark", "albatross", "alpaca", "anchovy", "antelope", "armadillo", "axolotl", "badger", "barracuda", "beagle",
  "bear", "bison", "bluejay", "bobcat", "buffalo", "bumblebee", "bunny", "butterfly", "camel", "canary",
  "capybara", "caribou", "catfish", "chameleon", "cheetah", "chickadee", "chinchilla", "chipmunk", "cicada", "clam",
  "condor", "corgi", "cougar", "coyote", "crab", "crane", "cricket", "crow", "cuckoo", "curlew",
  "dingo", "dolphin", "donkey", "dove", "dragonfly", "duck", "eagle", "egret", "elephant", "elk",
  "emu", "falcon", "ferret", "finch", "firefly", "flamingo", "fox", "frog", "gazelle", "gecko",
  "gerbil", "gibbon", "giraffe", "goat", "goldfish", "goose", "gopher", "gorilla", "grasshopper", "grouse",
  "gull", "hamster", "hare", "hawk", "hedgehog", "heron", "hippo", "horse", "hummingbird", "ibex",
  "ibis", "iguana", "impala", "jaguar", "jellyfish", "kangaroo", "kestrel", "kingfisher", "kitten", "kiwi",
  "koala", "koi", "ladybug", "lark", "lemur", "leopard", "lion", "llama", "lobster", "lynx",
  "macaw", "magpie", "manatee", "marmot", "meerkat", "mink", "mole", "mongoose", "moose", "moth",
  "narwhal", "newt", "nightingale", "ocelot", "octopus", "opossum", "orca", "oriole", "osprey", "ostrich",
  "otter", "owl", "panda", "panther", "parrot", "peacock", "pelican", "penguin", "pheasant", "pigeon",
  "platypus", "plover", "pony", "porcupine", "porpoise", "puffin", "puma", "quail", "quokka", "rabbit",
  "raccoon", "raven", "reindeer", "robin", "salamander", "salmon", "sandpiper", "seahorse", "seal", "shark",
  "sheep", "shrimp", "sloth", "snail", "sparrow", "squid", "squirrel", "starfish", "stingray", "stork",
  "swallow", "swan", "tapir", "tiger", "toad", "tortoise", "toucan", "trout", "tuna", "turtle",
  "urchin", "vole", "wallaby", "walrus", "warbler", "weasel", "whale", "wolf", "wombat", "woodpecker",
  "wren", "yak", "zebra",
] as const;

/** Returns a uniformly random integer in [0, n). */
function randomIndex(n: number): number {
  // Largest multiple of n that fits in 32 bits; values at or above it are thrown away (no modulo bias).
  const limit = 2 ** 32 - (2 ** 32 % n);
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0]! < limit) return buf[0]! % n;
  }
}

/**
 * Returns a name like "humble-dolphin", or "humble-dolphin-4821" with `withNumber`,
 * for when the short names are getting crowded. Every result matches CONTENT_ID_PATTERN.
 */
export function randomName(options: { withNumber?: boolean } = {}): string {
  const name = `${ADJECTIVES[randomIndex(ADJECTIVES.length)]}-${NOUNS[randomIndex(NOUNS.length)]}`;
  return options.withNumber ? `${name}-${1000 + randomIndex(9000)}` : name;
}
