import path from "node:path";

/**
 * Two episode numbers that belong to one file, e.g. S29E11E12, S15E13-E14, S13E63-64 or 7x05-06.
 */
const TWO_EPISODES =
  /(?<![\da-z])(?:s\d{1,2}[\s._-]*e|\d{1,2}x)(?<first>\d{1,3})(?:[\s._-]*(?<marker>e)|-)(?<second>\d{1,3})(?![\da-z])(?<rest>.*)/iu;

const THIRD_EPISODE = /^-\d{1,3}(?![\da-z])/iu;

/**
 * Returns the number of the second episode if a file holds two episodes in a row.
 *
 * Only the file's own name counts, because a folder can carry the range of a whole season. A second number without an E
 * must be written like the first, so that S02E04-5.1 is not taken for two episodes. Neither is a list of three or more.
 */
export function getSecondEpisodeNumber(filePath: string) {
  const groups = TWO_EPISODES.exec(path.basename(filePath))?.groups;

  if (
    !groups?.["first"] ||
    !groups["second"] ||
    THIRD_EPISODE.test(groups["rest"] ?? "")
  ) {
    return null;
  }

  const { first, marker, second } = groups;

  if (!marker && (second.length < 2 || second.length !== first.length)) {
    return null;
  }

  return Number(second) === Number(first) + 1 ? Number(second) : null;
}
