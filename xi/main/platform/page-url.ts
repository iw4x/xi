import {
  pathToFileURL,
} from "node:url";

// How we load the page and later recognize the messages that come from it.
//
// We only accept a message from the frame that shows our page, and we find
// out which page a frame shows from the URL that Chromium reports for it.
// So the URL we load has to be the one Chromium will report back, or every
// message is dropped, the first request for a view included, and the
// window stays empty.
//
// In a package, Forge's webpack plugin gives the page's location as the
// text "file://" with the page's path appended, unescaped. That is not a
// URL: Windows paths carry a drive letter and backslashes, and a path
// anywhere can contain a space, '#', and '%'. Chromium repairs what it can
// when loading such a string and reports the repaired URL, and parsing
// it as a URL ourselves won't do either, since a '#' would end the path.
// So we take the path back out of the text and make a file URL from it,
// with the escapes it needs, and that is what we load. While developing,
// the location is the dev server's URL, which we take as it is.

// Return the URL to load for Forge's location of the page. Read its path
// as a Windows one if windows is true (which is where we run, except in
// the tests).
//
export function
to_url (location: string, windows: boolean): URL
{
  const scheme = "file://";

  if (!location.startsWith (scheme))
    return new URL (location);

  return pathToFileURL (location.slice (scheme.length), {windows});
}

// Return whether the URL a frame reports is the page's.
//
// Note that Chromium may escape a character that we left alone, and the
// other way around, so we compare the paths with the escapes undone. The
// query and the fragment don't change which file the frame shows and we
// leave them out. A URL that doesn't parse, and one whose escapes don't
// decode, is someone else's.
//
export function
same_page (url: string, page: URL): boolean
{
  if (!URL.canParse (url))
    return false;

  const u = new URL (url);

  try
  {
    return u.protocol === page.protocol &&
           u.host     === page.host     &&
           decodeURIComponent (u.pathname) ===
             decodeURIComponent (page.pathname);
  }
  catch
  {
    return false;
  }
}
