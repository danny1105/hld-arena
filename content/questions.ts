export type Difficulty = 'easy' | 'medium' | 'hard';

/**
 * Tracks group questions by the kind of company they are typically practised for.
 * They are topical tags (a question may belong to several), not claims about any company's interviews.
 */
export const TRACKS = [
  { id: 'big-tech', label: 'Big Tech' },
  { id: 'hft', label: 'HFT / Trading' },
  { id: 'ai-labs', label: 'AI Labs' },
  { id: 'india', label: 'Indian Companies' },
] as const;
export type Track = (typeof TRACKS)[number]['id'];
export const TRACK_IDS: readonly string[] = TRACKS.map((t) => t.id);

export interface Question {
  id: string; title: string; category: string; difficulty: Difficulty;
  tracks: Track[];
  /**
   * Curated interviewer-style scenario shown on the canvas of a new session. It describes the problem to solve,
   * not requirements, components, technologies or numbers. Hand-written; never generated at runtime.
   */
  problem: string;
  /** Optional, curated by hand: companies this question is commonly associated with. Not verified by the app. */
  companies?: string[];
}

const q = (title: string, category: string, difficulty: Difficulty, tracks: Track[], problem: string, companies?: string[]): Question => ({
  id: title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
  title, category, difficulty, tracks, problem, ...(companies ? { companies } : {}),
});

export const questions: Question[] = [
  q('URL Shortener', 'Web Services', 'easy', ['big-tech', 'india'],
    'A marketing team shares links across emails, social posts and printed materials, but the full web addresses are long and awkward to share. The company wants people who follow a shorter link to arrive at the original page. Design a URL shortening service for the company.'),
  q('Distributed Message Queue', 'Messaging', 'hard', ['big-tech', 'ai-labs'],
    'Teams across a growing company need their services to exchange work and events without calling each other directly. Today each team builds its own ad hoc mechanism, and a problem in one service often spreads to others. Design a distributed message queue that the whole company can use for this kind of asynchronous communication.'),
  q('Distributed Cache', 'Storage', 'medium', ['big-tech', 'india'],
    'A growing online marketplace is experiencing increasing database load and slower response times as its user base expands. Multiple application instances frequently access the same data, resulting in repeated expensive operations. Design a distributed caching system that addresses this problem.'),
  q('Rate Limiter', 'Infrastructure', 'medium', ['big-tech', 'ai-labs'],
    'A public-facing platform exposes its services to many customers and partners. A few heavy users occasionally degrade the experience of everyone else, and some traffic is clearly abusive. The company wants control over how much each caller can consume. Design a rate limiting system for the platform.'),
  q('Distributed Job Scheduler', 'Infrastructure', 'hard', ['big-tech', 'ai-labs'],
    'Engineering teams at a growing company run recurring reports, cleanups and data jobs on individual servers using ad hoc timers. These jobs are hard to track and inconsistently executed. Design a distributed job scheduling system that teams can rely on to run their work at the right time.'),
  q('Notification System', 'Messaging', 'medium', ['big-tech', 'india'],
    'A consumer app wants to keep users informed about activity that matters to them, such as order updates, account alerts and promotions. Each product team currently builds its own way of reaching users, leading to inconsistent experiences. Design a notification system that the entire company can use to reach its users.'),
  q('Payment Gateway', 'Fintech', 'hard', ['big-tech', 'india'],
    'An online business wants to accept payments from customers on its website and mobile app, but integrating separately with each payment provider has become costly and error-prone. Design a payment gateway that lets merchants accept payments from their customers.'),
  q('E-commerce Ordering System', 'Fintech', 'medium', ['big-tech', 'india'],
    'An online retailer is expanding its catalogue and customer base. Customers browse products, place orders and expect to receive them, while several internal teams handle stock, payments and fulfilment. Design the ordering system that takes a customer\'s purchase from checkout through to completion.'),
  q('Distributed Key-Value Store', 'Storage', 'hard', ['big-tech'],
    'Several product teams at a growing company need a simple way to store and retrieve data by a unique key, but the existing single-server database is becoming a limitation as usage grows. Design a distributed key-value store to serve these teams.'),
  q('Search Autocomplete', 'Search', 'medium', ['big-tech'],
    'A large e-commerce site wants to help shoppers find products faster. As a user begins typing in the search box, the site should offer suggestions to complete the query. Design the search autocomplete experience for the platform.'),
  q('Chat Application', 'Realtime', 'medium', ['big-tech', 'india'],
    'A company wants to launch a messaging application that lets people communicate with friends, family and groups from their phones and browsers. Design a chat application for this purpose.'),
  q('Distributed Logging', 'Observability', 'medium', ['big-tech'],
    'A company runs many services across many machines. When something goes wrong, engineers have to log in to individual servers to hunt for the relevant log files. Design a distributed logging system that gives engineers a better way to work with the logs produced across the company.'),
  q('Metrics Aggregation', 'Observability', 'hard', ['big-tech'],
    'A company operates many services and wants its engineers to understand how those services behave over time. Each service produces numerical measurements, such as request counts and response times, but they are scattered and difficult to compare. Design a system that collects and aggregates these metrics for the whole organization.'),
  q('File Storage System', 'Storage', 'medium', ['big-tech'],
    'A company wants to offer its users a place to store their files online, access them from any device and share them with others. Design a file storage system that supports this experience.'),
  q('News Feed', 'Social', 'medium', ['big-tech'],
    'A social networking platform wants each user to see a personalized stream of updates from the people and pages they follow whenever they open the app. Design the news feed for this platform.'),
  q('Ride-Sharing Platform', 'Realtime', 'hard', ['big-tech', 'india'],
    'A startup wants to connect people who need a ride with drivers who are nearby and available. Riders and drivers are constantly moving, and both expect the experience to feel immediate. Design the ride-sharing platform.'),
  q('Video Streaming Platform', 'Media', 'hard', ['big-tech', 'india'],
    'A media company wants subscribers to watch its library of videos on phones, laptops and televisions at any time. Viewers are spread across many regions and have very different network conditions. Design a video streaming platform for the company.'),
  q('Distributed Lock Manager', 'Coordination', 'hard', ['big-tech'],
    'Several services running on different machines occasionally need to ensure that only one of them performs a particular task or modifies a particular resource at a time. Today each team improvises its own approach. Design a distributed lock manager that these services can rely on.'),
  q('Workflow Engine', 'Infrastructure', 'hard', ['big-tech', 'ai-labs'],
    'An organization executes complex business processes involving multiple operations across independent services. Some processes complete within seconds, while others may continue for hours or days. Design a distributed workflow execution engine to manage these processes.'),
  q('Vector Database', 'Storage', 'hard', ['big-tech', 'ai-labs'],
    'A company is building search and recommendation features based on numerical representations, called embeddings, of text, images and other content. Existing databases are not well suited to finding items similar to a given item. Design a vector database to support these use cases.'),
  // Draft additions so every track has content; curate freely.
  q('Limit Order Book and Matching Engine', 'Trading', 'hard', ['hft'],
    'A new electronic trading venue lets participants buy and sell a financial instrument. Participants submit orders to buy or sell at prices of their choosing, and the venue pairs compatible orders into trades. Design the order book and matching engine at the core of this venue.'),
  q('Market Data Feed Distribution', 'Trading', 'hard', ['hft'],
    'A trading firm receives continuous streams of price and trade updates from several exchanges. Many internal systems, such as trading strategies, risk monitors and dashboards, all need this information. Design a system that distributes market data from the exchanges to these internal consumers.'),
  q('LLM Inference Serving Platform', 'AI Infrastructure', 'hard', ['ai-labs'],
    'A company has trained several large language models and wants its products and external developers to use them through an API. Running these models is expensive and resource-intensive. Design an inference serving platform that makes the models available to users.'),
  q('GPU Training Job Scheduler', 'AI Infrastructure', 'hard', ['ai-labs'],
    'A research organization owns a shared cluster of GPU machines that many teams use to train machine learning models. Teams currently coordinate usage informally, leaving expensive hardware idle at times and teams waiting at others. Design a scheduler for training jobs on this shared cluster.'),
  q('UPI-style Instant Payment System', 'Fintech', 'hard', ['india'],
    'A country\'s banks want to let people send money to one another instantly from their phones, using a simple identifier instead of bank account details. Customers hold accounts at many different banks. Design an instant payment system that supports this.'),
  q('Quick-Commerce Order Dispatch', 'Commerce', 'hard', ['india'],
    'A quick-commerce company delivers groceries and everyday items to customers within minutes from nearby local warehouses. Orders arrive continuously and delivery partners are constantly on the move. Design the system that dispatches orders to delivery partners.'),
  // Infrastructure and distributed-systems expansion.
  q('Consistent Hashing', 'Distributed Systems', 'medium', ['big-tech', 'india'],
    'A company stores data across a group of servers and spreads that data among them. Servers are occasionally added or removed as demand changes, and each change disrupts how the data is distributed. Design a data distribution scheme for this group of servers.'),
  q('Distributed ID Generator', 'Infrastructure', 'medium', ['big-tech', 'india'],
    'Many services across a company\'s platform create records, such as orders, messages and users, and each record needs its own identifier. Teams currently rely on different approaches, and identifiers are inconsistent across systems. Design a distributed identifier generation service for the company.'),
  q('API Gateway', 'Infrastructure', 'medium', ['big-tech', 'india'],
    'A growing e-commerce company has migrated from a monolithic application to a microservices architecture. Its mobile application, website and third-party partners currently communicate directly with multiple backend services. As the number of services and consumers grows, managing these interactions becomes increasingly difficult. Design a centralized API Gateway for the company.'),
  q('Service Discovery', 'Infrastructure', 'medium', ['big-tech', 'ai-labs'],
    'A company runs a growing number of microservices whose instances come and go as the system adapts to demand. Services need to find and communicate with one another, but their locations keep changing. Design a service discovery system for this environment.'),
  q('Distributed Configuration Store', 'Coordination', 'hard', ['big-tech', 'ai-labs'],
    'A company runs many services in several environments, and their settings are currently scattered across files and deployment scripts. Changing a setting is slow and risky. Design a distributed configuration store that services can use to obtain their settings.'),
  q('Distributed Transaction Coordinator', 'Coordination', 'hard', ['big-tech', 'india'],
    'A business operation, such as booking a trip, requires updates across several independent services, each managing its own data. If one step fails, the business is left with inconsistent results. Design a system that coordinates such operations across services.'),
  q('Change Data Capture System', 'Data Infrastructure', 'hard', ['big-tech'],
    'A company\'s main operational databases hold its most important data. Other systems, such as search, analytics and caches, need to stay informed about what changes in those databases, but periodically copying whole tables is slow and wasteful. Design a change data capture system for the company.'),
  q('Web Crawler', 'Search', 'hard', ['big-tech', 'ai-labs'],
    'A company wants to build a search product over content on the public web, and first needs a way to discover and collect pages from across the internet. Design a web crawler that gathers this content.'),
  q('Feature Flag Platform', 'Infrastructure', 'medium', ['big-tech'],
    'Product teams at a company want to release new functionality gradually and be able to turn features on or off for different groups of users without deploying new code. Design a feature flag platform that supports this way of working.'),
  q('Distributed Search Engine', 'Search', 'hard', ['big-tech'],
    'A company has a large and growing collection of documents, such as product listings and articles, and wants its users to find relevant ones by typing words and phrases. Design a distributed search engine for this collection.'),
  q('Multi-tenant SaaS Platform', 'Architecture', 'hard', ['big-tech', 'india'],
    'A company is building a business software product to be sold to many separate customer organizations. Each organization has its own users, data and needs. Design the platform that serves all of these organizations.'),
  q('Distributed Counter', 'Distributed Systems', 'medium', ['big-tech'],
    'A popular website wants to display counts, such as the number of views, likes or shares on its content, and these numbers are updated by users all over the world. Design a distributed counting system for this purpose.'),
];

const DIFFS = new Set(['easy', 'medium', 'hard']);

export const isTrack = (v: unknown): v is Track => typeof v === 'string' && TRACK_IDS.includes(v);

/** Questions in any of the given tracks (all questions when `tracks` is empty or omitted). */
export const inTracks = (list: readonly Question[], tracks?: readonly string[]): Question[] =>
  !tracks || tracks.length === 0 ? [...list] : list.filter((x) => x.tracks.some((t) => tracks.includes(t)));

/** Throws on an invalid bank. */
export function validateQuestions(list: unknown): Question[] {
  if (!Array.isArray(list)) throw new Error('questions must be an array');
  const ids = new Set<string>();
  const titles = new Set<string>();
  for (const item of list) {
    const r = item as Record<string, unknown>;
    for (const k of ['id', 'title', 'category', 'problem'] as const) {
      const v = r?.[k];
      if (typeof v !== 'string' || !v.trim()) throw new Error(`question missing ${k}`);
    }
    if (typeof r.difficulty !== 'string' || !DIFFS.has(r.difficulty)) throw new Error(`bad difficulty for ${String(r.id)}`);
    if (!Array.isArray(r.tracks) || r.tracks.length === 0 || !r.tracks.every(isTrack) || new Set(r.tracks).size !== r.tracks.length) {
      throw new Error(`question ${String(r.id)} needs a non-empty list of unique, known tracks (${TRACK_IDS.join(', ')})`);
    }
    if (r.companies !== undefined && (!Array.isArray(r.companies) || !r.companies.every((c) => typeof c === 'string' && c.trim()))) {
      throw new Error(`companies for ${String(r.id)} must be a list of non-empty strings`);
    }
    if (ids.has(r.id as string)) throw new Error(`duplicate id ${String(r.id)}`);
    if (titles.has(r.title as string)) throw new Error(`duplicate title ${String(r.title)}`);
    ids.add(r.id as string);
    titles.add(r.title as string);
  }
  return list as Question[];
}
