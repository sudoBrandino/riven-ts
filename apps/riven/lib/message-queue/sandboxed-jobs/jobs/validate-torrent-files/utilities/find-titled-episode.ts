import path from "node:path";

interface TitledEpisode {
  id: string;
  title: string;
  /** The season and episode numbers that a file of this episode can have, e.g. 2:14 */
  lookupKeys: string[];
}

/**
 * The season and episode in a file name, e.g. S02E09, s02.e09 or 2x09.
 */
const EPISODE_MARKER =
  /(?<![\da-z])(?:s\d{1,2}[\s._-]*e\d{1,3}|\d{1,2}x\d{2,3})(?![\da-z])/iu;

/**
 * A second episode directly after the first, e.g. S02E09-E10 or S02E09-10.
 */
const SECOND_EPISODE = /^[\s._-]*(?:-\s*\d|e\d|&\s*e?\d)/iu;

/**
 * Words that can follow the title in a release name.
 */
const RELEASE_WORDS = new Set(
  (
    "4k uhd hdr sdr 8bit 10bit web webrip webdl blu bluray bdrip brrip dvd dvdrip hdtv pdtv dsr tvrip " +
    "amzn nf hulu dsnp hmax atvp pcok pmtp h x h264 h265 x264 x265 hevc avc xvid divx aac aac2 ac3 eac3 " +
    "dd dd2 dd5 ddp ddp2 ddp5 dts proper repack internal remastered"
  ).split(" "),
);
const RESOLUTION_OR_YEAR = /^(?:\d{3,4}[ip]|(?:19|20)\d{2})$/u;

/**
 * Titles that say too little to tell episodes apart, on their own or with a number.
 */
const GENERIC_WORDS = new Set(
  (
    "the series season episode part chapter volume day week night pilot premiere finale reunion special " +
    "tba tbd untitled one two three four five six seven eight nine ten i ii iii iv v vi vii viii ix x"
  ).split(" "),
);

const MINIMUM_TITLE_LENGTH = 6;

/**
 * One file with another episode's title may simply have the wrong name. Several show that the pack uses another order.
 */
const MINIMUM_FILES_WITH_OTHER_TITLE = 2;

const COMMON_WORDS = new Set(
  "a an and at by for from in into is it its of on or part pt the to with i ii iii iv v vi".split(
    " ",
  ),
);

function isReleaseWord(word: string) {
  return RELEASE_WORDS.has(word) || RESOLUTION_OR_YEAR.test(word);
}

function isGenericTitle(title: string) {
  return title
    .split(" ")
    .every((word) => GENERIC_WORDS.has(word) || /^\d+$/u.test(word));
}

function normalize(value: string) {
  return value
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/['’`]/gu, "")
    .replaceAll("&", " and ")
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Returns the words after the episode number, or null if there are none or the file holds two episodes.
 */
function getWordsAfterEpisodeNumber(fileName: string) {
  const { name } = path.parse(fileName);
  const marker = EPISODE_MARKER.exec(name);

  if (!marker) {
    return null;
  }

  const rest = name.slice(marker.index + marker[0].length);

  return SECOND_EPISODE.test(rest) ? null : normalize(rest);
}

/**
 * Checks that the words are exactly the title, followed by nothing or by the technical part of the release name.
 */
function isTitle(words: string, title: string) {
  if (words === title) {
    return true;
  }

  if (!words.startsWith(`${title} `)) {
    return false;
  }

  const [nextWord = ""] = words.slice(title.length + 1).split(" ");

  return isReleaseWord(nextWord);
}

function haveWordInCommon(a: string, b: string) {
  const words = new Set(a.split(" "));

  return b
    .split(" ")
    .some((word) => !COMMON_WORDS.has(word) && words.has(word));
}

/**
 * Checks whether enough file names have words where the title belongs to compare them with the episode titles.
 */
export function mayHaveTitles(fileNames: string[]) {
  const namesWithWords = fileNames.filter((fileName) => {
    const [firstWord] = getWordsAfterEpisodeNumber(fileName)?.split(" ") ?? [];

    return firstWord && !isReleaseWord(firstWord);
  });

  return namesWithWords.length >= MINIMUM_FILES_WITH_OTHER_TITLE;
}

/**
 * Finds the episode whose title is in a file name when the number in that name belongs to another episode.
 *
 * The title is only trusted over the number if the file name holds exactly the title of one single episode of the show,
 * and that title has nothing in common with the title of the numbered episode.
 */
function findTitledEpisode<T extends TitledEpisode>(
  fileName: string,
  lookupKey: string,
  episodes: T[],
): T | null {
  const words = getWordsAfterEpisodeNumber(fileName);

  if (!words) {
    return null;
  }

  const [match, ...otherMatches] = episodes.filter((episode) => {
    const title = normalize(episode.title);

    return (
      title.length >= MINIMUM_TITLE_LENGTH &&
      !isGenericTitle(title) &&
      isTitle(words, title)
    );
  });

  if (!match || otherMatches.length > 0) {
    return null;
  }

  const isNumberPlausible = episodes.some(
    ({ id, lookupKeys, title }) =>
      lookupKeys.includes(lookupKey) &&
      (id === match.id || haveWordInCommon(normalize(title), words)),
  );

  return isNumberPlausible ? null : match;
}

/**
 * Finds the files of a pack whose number belongs to another episode than their title.
 *
 * Some packs follow another episode order than the indexer, so their numbers point to the wrong episodes.
 *
 * @param files The files of the pack by the season and episode number in their name
 * @param episodes All episodes of the show
 * @returns The episode of each file that has to be matched by its title, by the same keys
 */
export function findTitledEpisodes<T extends TitledEpisode>(
  files: Map<string, { name: string }>,
  episodes: T[],
): Map<string, T> {
  const titledEpisodes = new Map<string, T>();

  for (const [lookupKey, { name }] of files) {
    const episode = findTitledEpisode(name, lookupKey, episodes);

    if (episode) {
      titledEpisodes.set(lookupKey, episode);
    }
  }

  const matchedIds = titledEpisodes
    .values()
    .map(({ id }) => id)
    .toArray();

  if (
    matchedIds.length < MINIMUM_FILES_WITH_OTHER_TITLE ||
    new Set(matchedIds).size !== matchedIds.length
  ) {
    return new Map();
  }

  return titledEpisodes;
}
