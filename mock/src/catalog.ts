export type Title = {
  id: string
  name: string
  year: number
  minutes: number
  genres: string
  synopsis: string
  credits: string
  cast: string
  episode?: [code: string, title: string]
  hd?: boolean
}

export const library: Title[] = [
  {
    id: 'dune',
    name: 'Dune: Part Two',
    year: 2024,
    minutes: 166,
    genres: 'Sci-Fi, Adventure',
    synopsis:
      'Paul Atreides unites with Chani and the Fremen on a path of revenge against the conspirators who destroyed his family.',
    credits: 'Denis Villeneuve',
    cast: 'Timothée Chalamet, Zendaya, Rebecca Ferguson, Javier Bardem',
  },
  {
    id: 'severance',
    name: 'Severance',
    year: 2022,
    minutes: 48,
    genres: 'Thriller, Sci-Fi',
    episode: ['S2 E1', 'Hello, Ms. Cobel'],
    synopsis:
      'Mark returns to the severed floor at Lumon, where familiar hallways lead to an unfamiliar team and a new set of rules.',
    credits: 'Dan Erickson',
    cast: 'Adam Scott, Britt Lower, Zach Cherry, John Turturro',
  },
  {
    id: 'interstellar',
    name: 'Interstellar',
    year: 2014,
    minutes: 169,
    genres: 'Sci-Fi, Drama',
    synopsis:
      'As crops fail on Earth, a former pilot leaves his family behind to search for a habitable planet on the far side of a wormhole.',
    credits: 'Christopher Nolan',
    cast: 'Matthew McConaughey, Anne Hathaway, Jessica Chastain',
  },
  {
    id: 'bear',
    name: 'The Bear',
    year: 2022,
    minutes: 34,
    genres: 'Drama, Comedy',
    hd: true,
    episode: ['S3 E3', 'Doors'],
    synopsis:
      'There’s no such thing as a quiet night at The Bear. The daily demands of the new menu put everyone in the kitchen under pressure.',
    credits: 'Christopher Storer',
    cast: 'Jeremy Allen White, Ayo Edebiri, Ebon Moss-Bachrach',
  },
  {
    id: 'shogun',
    name: 'Shōgun',
    year: 2024,
    minutes: 58,
    genres: 'Drama, History',
    episode: ['S1 E4', 'The Eightfold Fence'],
    synopsis:
      'In a fishing village, Blackthorne must show Toranaga’s men what his cannons can do. Mariko faces a difficult assignment.',
    credits: 'Rachel Kondo, Justin Marks',
    cast: 'Hiroyuki Sanada, Anna Sawai, Cosmo Jarvis',
  },
  {
    id: 'blade',
    name: 'Blade Runner 2049',
    year: 2017,
    minutes: 164,
    genres: 'Sci-Fi, Mystery',
    synopsis:
      'A discovery on a remote farm sends Officer K searching for Rick Deckard, a blade runner who disappeared thirty years ago.',
    credits: 'Denis Villeneuve',
    cast: 'Ryan Gosling, Harrison Ford, Ana de Armas',
  },
  {
    id: 'last',
    name: 'The Last of Us',
    year: 2023,
    minutes: 49,
    genres: 'Drama, Adventure',
    episode: ['S1 E4', 'Please Hold to My Hand'],
    synopsis:
      'Joel and Ellie take a detour through Kansas City and find themselves caught in a conflict between the city’s survivors.',
    credits: 'Craig Mazin, Neil Druckmann',
    cast: 'Pedro Pascal, Bella Ramsey, Melanie Lynskey',
  },
  {
    id: 'andor',
    name: 'Andor',
    year: 2022,
    minutes: 40,
    genres: 'Sci-Fi, Thriller',
    episode: ['S1 E1', 'Kassa'],
    synopsis:
      'A search for his missing sister draws Cassian Andor into a chain of events that will shape the rebellion against the Empire.',
    credits: 'Tony Gilroy',
    cast: 'Diego Luna, Stellan Skarsgård, Adria Arjona',
  },
  {
    id: 'f1',
    name: 'F1 The Movie',
    year: 2025,
    minutes: 155,
    genres: 'Action, Drama',
    synopsis:
      'A veteran driver gets one last shot at Formula 1 when an old friend asks him to join a struggling team alongside a gifted rookie.',
    credits: 'Joseph Kosinski',
    cast: 'Brad Pitt, Damson Idris, Kerry Condon, Javier Bardem',
  },
  {
    id: 'sinners',
    name: 'Sinners',
    year: 2025,
    minutes: 138,
    genres: 'Horror, Drama',
    synopsis:
      'Twin brothers return to Mississippi to open a juke joint. On opening night, strangers arrive at the door with an unnerving request.',
    credits: 'Ryan Coogler',
    cast: 'Michael B. Jordan, Hailee Steinfeld, Miles Caton',
  },
  {
    id: 'robot',
    name: 'The Wild Robot',
    year: 2024,
    minutes: 102,
    genres: 'Animation, Family',
    synopsis:
      'A shipwrecked robot learns to speak to the animals on a remote island and finds herself raising an orphaned gosling.',
    credits: 'Chris Sanders',
    cast: 'Lupita Nyong’o, Pedro Pascal, Kit Connor',
  },
  {
    id: 'past',
    name: 'Past Lives',
    year: 2023,
    minutes: 106,
    genres: 'Romance, Drama',
    hd: true,
    synopsis:
      'Two childhood friends meet again in New York after twenty-four years apart. Over one week, they wonder about the lives they might have shared.',
    credits: 'Celine Song',
    cast: 'Greta Lee, Teo Yoo, John Magaro',
  },
  {
    id: 'alien',
    name: 'Alien: Romulus',
    year: 2024,
    minutes: 119,
    genres: 'Sci-Fi, Horror',
    synopsis:
      'A group of young colonists boards an abandoned space station in search of a way off their planet. Something is still alive inside.',
    credits: 'Fede Álvarez',
    cast: 'Cailee Spaeny, David Jonsson, Archie Renaux',
  },
  {
    id: 'flow',
    name: 'Flow',
    year: 2024,
    minutes: 85,
    genres: 'Animation, Adventure',
    hd: true,
    synopsis:
      'As flood water rises, a solitary cat takes refuge on a sailboat already occupied by an unlikely group of animals.',
    credits: 'Gints Zilbalodis',
    cast: 'A film without dialogue',
  },
  {
    id: 'batman',
    name: 'The Batman',
    year: 2022,
    minutes: 176,
    genres: 'Action, Crime',
    synopsis:
      'A killer targeting Gotham’s most powerful citizens leaves a series of riddles that force Batman to investigate his own family history.',
    credits: 'Matt Reeves',
    cast: 'Robert Pattinson, Zoë Kravitz, Jeffrey Wright',
  },
  {
    id: 'arrival',
    name: 'Arrival',
    year: 2016,
    minutes: 116,
    genres: 'Sci-Fi, Drama',
    synopsis:
      'A linguist is called to a site in Montana to decipher the language of visitors whose ships have appeared all over the world.',
    credits: 'Denis Villeneuve',
    cast: 'Amy Adams, Jeremy Renner, Forest Whitaker',
  },
  {
    id: 'budapest',
    name: 'The Grand Budapest Hotel',
    year: 2014,
    minutes: 100,
    genres: 'Comedy, Adventure',
    hd: true,
    synopsis:
      'A concierge and his trusted lobby boy set out to protect a priceless painting as a dispute over an inheritance turns dangerous.',
    credits: 'Wes Anderson',
    cast: 'Ralph Fiennes, Tony Revolori, Saoirse Ronan',
  },
  {
    id: 'days',
    name: 'Perfect Days',
    year: 2023,
    minutes: 124,
    genres: 'Drama',
    hd: true,
    synopsis:
      'In Tokyo, a cleaner builds a life around music, books and the light through the trees. A surprise visitor disrupts his careful routine.',
    credits: 'Wim Wenders',
    cast: 'Kōji Yakusho, Tokio Emoto, Arisa Nakano',
  },
  {
    id: 'holdovers',
    name: 'The Holdovers',
    year: 2023,
    minutes: 133,
    genres: 'Comedy, Drama',
    hd: true,
    synopsis:
      'A teacher, a student and a cook spend the winter holidays together at an almost empty boarding school in New England.',
    credits: 'Alexander Payne',
    cast: 'Paul Giamatti, Da’Vine Joy Randolph, Dominic Sessa',
  },
  {
    id: 'fallout',
    name: 'Fallout',
    year: 2024,
    minutes: 74,
    genres: 'Sci-Fi, Adventure',
    episode: ['S1 E1', 'The End'],
    synopsis: 'A young vault dweller ventures out into a transformed Los Angeles in search of her father.',
    credits: 'Geneva Robertson-Dworet, Graham Wagner',
    cast: 'Ella Purnell, Aaron Moten, Walton Goggins',
  },
  {
    id: 'lotus',
    name: 'The White Lotus',
    year: 2021,
    minutes: 54,
    genres: 'Comedy, Drama',
    episode: ['S1 E1', 'Arrivals'],
    synopsis:
      'A new group of guests arrives at a luxury resort in Hawaii, bringing a tangle of secrets with them.',
    credits: 'Mike White',
    cast: 'Jennifer Coolidge, Murray Bartlett, Natasha Rothwell',
  },
  {
    id: 'slow',
    name: 'Slow Horses',
    year: 2022,
    minutes: 53,
    genres: 'Thriller, Drama',
    episode: ['S1 E1', 'Failure’s Contagious'],
    synopsis:
      'Sidelined at Slough House after a costly mistake, an MI5 agent sees a chance to prove himself when a student is kidnapped.',
    credits: 'Will Smith',
    cast: 'Gary Oldman, Jack Lowden, Kristin Scott Thomas',
  },
  {
    id: 'dark',
    name: 'Dark',
    year: 2017,
    minutes: 52,
    genres: 'Mystery, Sci-Fi',
    hd: true,
    episode: ['S1 E1', 'Secrets'],
    synopsis:
      'A boy goes missing in a small German town. As the search spreads into the forest, old secrets begin to resurface.',
    credits: 'Baran bo Odar, Jantje Friese',
    cast: 'Louis Hofmann, Lisa Vicari, Oliver Masucci',
  },
  {
    id: 'substance',
    name: 'The Substance',
    year: 2024,
    minutes: 141,
    genres: 'Horror, Drama',
    synopsis:
      'A television star is offered a treatment that promises a younger version of herself. The two must share time equally.',
    credits: 'Coralie Fargeat',
    cast: 'Demi Moore, Margaret Qualley, Dennis Quaid',
  },
]

export const findTitle = (id: string) => library.find((t) => t.id === id)!
export const recent = [
  'f1',
  'sinners',
  'andor',
  'robot',
  'past',
  'alien',
  'flow',
  'batman',
  'arrival',
  'dune',
  'budapest',
  'holdovers',
].map(findTitle)
export const originalProgress: Record<string, number> = {
  severance: 26 * 60,
  interstellar: 112 * 60,
  bear: 9 * 60,
  shogun: 34 * 60,
  blade: 61 * 60,
  last: 28 * 60,
}
const customArt = new Set([
  'dune',
  'severance',
  'bear',
  'shogun',
  'blade',
  'last',
  'interstellar',
  'andor',
  'f1',
  'batman',
  'sinners',
  'past',
  'arrival',
])
export const hasLogo = (title: Title) => customArt.has(title.id)
export function art(title: Title, kind: 'wide' | 'scene' | 'poster' | 'still' | 'logo') {
  if (!hasLogo(title) && (kind === 'scene' || kind === 'still')) kind = 'wide'
  const extension = kind !== 'logo' ? 'jpg' : title.id === 'severance' ? 'svg' : 'png'
  return '/art/' + title.id + '-' + kind + '.' + extension
}
export function duration(minutes: number) {
  const h = Math.floor(minutes / 60)
  return [h && h + 'h', minutes % 60 && (minutes % 60) + 'm'].filter(Boolean).join(' ') || '0m'
}
export function clock(seconds: number) {
  const s = Math.floor(seconds)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60)
}
export const quality = (t: Title) => (t.hd ? '1080p' : '4K HDR')
export type Progress = Record<string, number>
