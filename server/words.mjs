// Server-side word pool for arena fights (lowercase subset of COMMON_WORDS in
// src/data/words.ts). The relay picks every fight's words itself, so no player
// can hand it a repetitive or pre-memorised list. Regenerate if that list changes.
export const FIGHT_WORDS = Object.freeze([
  "the", "be", "to", "of", "and", "a", "in", "that", "have", "it", "for", "not", "on", "with", "he", "as",
  "you", "do", "at", "this", "but", "his", "by", "from", "they", "we", "say", "her", "she", "or", "an", "will",
  "my", "one", "all", "would", "there", "their", "what", "so", "up", "out", "if", "about", "who", "get", "which", "go",
  "me", "when", "make", "can", "like", "time", "no", "just", "him", "know", "take", "people", "into", "year", "your", "good",
  "some", "could", "them", "see", "other", "than", "then", "now", "look", "only", "come", "its", "over", "think", "also", "back",
  "after", "use", "two", "how", "our", "work", "first", "well", "way", "even", "new", "want", "because", "any", "these", "give",
  "day", "most", "us", "find", "tell", "ask", "seem", "feel", "try", "leave", "call", "need", "become", "between", "high", "really",
  "something", "another", "much", "family", "own", "while", "number", "part", "turn", "start", "might", "show", "course", "great", "little", "hold",
  "run", "keep", "head", "help", "follow", "around", "possible", "house", "let", "small", "large", "big", "point", "night", "country", "place",
  "hand", "life", "still", "never", "world", "those", "under", "last", "right", "during", "today", "again", "change", "play", "system", "program",
  "data", "state", "case", "power", "city", "business", "company", "line", "problem", "fact", "service", "side", "provide", "order", "develop", "present",
  "result", "available", "market", "table", "early", "build", "money", "ground", "behind", "face", "important", "body", "ever", "meeting", "team", "member",
  "however", "public", "group", "value", "enough", "both", "until", "study", "water", "long", "very", "words", "called", "where", "through", "before",
  "move", "too", "same", "does", "set", "three", "air", "put", "home", "read", "port", "spell", "add", "land", "here", "must",
  "such", "act", "why", "men", "went", "light", "kind", "off", "picture", "animal", "mother", "near", "self", "earth", "father", "stand",
  "page", "should", "found", "answer", "school", "grow", "learn", "plant", "cover", "food", "sun", "four", "eye", "thought", "tree", "cross",
  "farm", "hard", "story", "saw", "far", "sea", "draw", "left", "late", "press", "close", "real", "few", "north", "book", "carry",
  "took", "science", "eat", "room", "friend", "began", "idea", "fish", "mountain", "stop", "base", "hear", "horse", "cut", "sure", "watch",
  "color", "wood", "main", "plain", "girl", "usual", "young", "ready", "above", "red", "list", "though", "talk", "bird", "soon", "dog",
  "direct", "song", "measure", "door", "product", "black", "short", "numeral", "class", "wind", "question", "happen", "complete", "ship", "area", "half",
  "rock", "fire", "south", "piece", "told", "knew", "pass", "since", "top", "whole", "king", "street", "inch", "multiply", "nothing", "stay",
  "wheel", "full", "force", "blue", "object", "decide", "surface", "deep", "moon", "island", "foot", "busy", "test", "record", "boat",
]);
