const email = { name: 'Email' } as const

function reddit(author: string, post: string, comment?: string) {
  return {
    name: 'Reddit' as const,
    author,
    href: `https://www.reddit.com/r/MemryNote/comments/${post}/${comment ? `comment/${comment}/` : ''}`
  }
}

function discord(author: string, message: string, channel = '1561685485275971648') {
  return {
    name: 'Discord' as const,
    author,
    href: `https://discord.com/channels/1561676339516407879/${channel}/${message}`
  }
}

/** One sentence from the `central-tool` quote, for the spot under the hero. */
export const heroTestimonial = {
  source: reddit('PaulJNorris', '1w5sb4f', 'p7jf0cj'),
  quote: (
    <>
      I am now switching over to this as my central tool, <strong>I am using it every day.</strong>
    </>
  )
}

export const testimonials = [
  {
    id: 'projects',
    source: reddit('simplybreana', '1wgu9hi'),
    quote: (
      <>
        As someone who loves to create and learn and cycle through projects,{' '}
        <em data-tone="red">MemryNote</em> <strong>has made my life SO much easier.</strong>{' '}
        Projects feel manageable now and exciting having a tool that does everything you need and
        more.
      </>
    )
  },
  {
    id: 'native-features',
    source: discord('cozyprincess.uwu', '1570236237946556488'),
    quote: (
      <>
        Obsidian is cool, but what I love about <em data-tone="blue">MemryNote</em> is that{' '}
        <strong>it does natively what obsidian doesn’t</strong> and it removes some complexity while
        adding more intuitive functionality.
      </>
    )
  },
  {
    id: 'everything-in-one',
    source: reddit('L0b5ang', '1uqtewv', 'oy9kzis'),
    quote: (
      <>
        I feel like this is exactly the{' '}
        <strong>everything-in-one-place-app I have been looking for</strong> since I first
        discovered Obsidian and got overwhelmed with it.
      </>
    )
  },
  {
    id: 'sync',
    source: email,
    quote: (
      <>
        One of the features I appreciate the most is the{' '}
        <strong>flawless syncing between the Desktop app and iPhone app.</strong> I have completely
        switched over from Noteplan to your app for project management, mainly because of syncing
        frustration with Noteplan. Your app is so much more aesthetically pleasing as well.
      </>
    )
  },
  {
    id: 'local-markdown',
    source: discord('chackan', '1570027508878016513'),
    quote: (
      <>
        I wanted something like Notion but{' '}
        <strong>local based and Markdown based for future proof.</strong> […] Ended up trying{' '}
        <em data-tone="orange">MemryNote</em> […] and it is what I wanted with Notion features
        (blocks, tasks, and such) but with Obsidians local first compromise!{' '}
        <strong>Kind of the dream match up, really.</strong>
      </>
    )
  },
  {
    id: 'ease-of-use',
    source: email,
    quote: (
      <>
        I tried Obsidian for a bit, and while I loved the ability to personalise,{' '}
        <strong>
          I ended up liking <em data-tone="red">Memrynote</em> much better for its overall ease of
          use
        </strong>{' '}
        and now I rely on it for my notes.
      </>
    )
  },
  {
    id: 'meetings',
    source: email,
    quote: (
      <>
        The integration with my Google calendar is also incredibly useful -{' '}
        <strong>
          I can stay in <em data-tone="blue">MemryNote</em> pretty much entirely now:
        </strong>{' '}
        I know when my next meeting is coming up, I can take notes during the meeting, and I have a
        centralised task list that links back to the daily note where I captured the task.
      </>
    )
  },
  {
    id: 'daily-driver',
    source: reddit('PaulJNorris', '1x0ofrq', 'pfenq5a'),
    quote: (
      <>
        <em data-tone="orange">MemryNote</em> <strong>is now my daily driver,</strong> so from a
        desktop point of view I don't have anything huge to request
      </>
    )
  },
  {
    id: 'memory',
    source: discord('cozyprincess.uwu', '1574924759400194152'),
    quote: (
      <>
        I personally like the name! And it’s honestly helped my memory while simultaneously being
        great at <strong>holding what my brain memory does not,</strong> so I think it is quite
        fitting.
      </>
    )
  },
  {
    id: 'design',
    source: email,
    quote: (
      <>
        As for the app itself, the least I can say is that it's "perfect." It combines{' '}
        <strong>
          a great design, like the home screen layout and widgets, with smooth performance.
        </strong>
      </>
    )
  },
  {
    id: 'central-tool',
    source: heroTestimonial.source,
    quote: (
      <>
        Thanks for the update Kaan, this is fantastic. I am now switching over to this as my central
        tool, <strong>I am using it every day.</strong> This has fixed all of the issues I was
        having. Excited to see what comes next.
      </>
    )
  },
  {
    id: 'apple-apps',
    source: reddit('Pekaer_58', '1xcuonf', '19rigiqmqkko3'),
    quote: (
      <>
        Memry is becoming my favorite and <strong>replacing the stock apps</strong> that are not
        sufficiently integrated in Apple’s ecosystem.
      </>
    )
  },
  {
    id: 'linked-tasks',
    source: reddit('ChackanKun', '1xcuonf', '19rjz3ru8vna9'),
    quote: (
      <>
        One of the features that highlights the multipurpose of <em data-tone="red">MemryNote</em>!
        And one that was missing in many other apps of the same kind. It is very useful to be taking
        a note and just <strong>create a task linked to that note</strong>
      </>
    )
  },
  {
    id: 'discovery',
    source: reddit('simplybreana', '1vti23x', 'p4thd9w'),
    quote: (
      <>
        I’m really loving the program so far though!{' '}
        <strong>I’ve been looking for something with these features</strong> so I’m excited to have
        found something!
      </>
    )
  },
  {
    id: 'beta',
    source: reddit('ChackanKun', '1x0ofrq', 'peq0s7w'),
    quote: (
      <>
        Even if this is called a beta, it sure is already full on functionalities, and{' '}
        <strong>your quick responses and fixes have been great!</strong>
      </>
    )
  },
  {
    id: 'sidebar',
    source: reddit('PaulJNorris', '1wspdw0', 'pcrqngw'),
    quote: (
      <>
        What an incredible update.{' '}
        <strong>The visual changes are beautiful and work really well,</strong> love the sidebar
        picker as it is now.
      </>
    )
  },
  {
    id: 'simplicity',
    source: reddit('simplybreana', '1wgu9hi'),
    quote: (
      <>
        Thank goodness I kept looking and didn't settle for note/project management/task apps that
        lacked necessary features or <strong>made the easy stuff a complicated chore.</strong>
      </>
    )
  },
  {
    id: 'capture-inbox',
    source: reddit('PixelJulian', '1x0ofrq', 'pf1l4pg'),
    quote: (
      <>
        the quick capture inbox (<strong>perfect for sorting stuff later</strong> - thankfully the
        creator also has ADHD, lol) […] Having more flexibility with formatting text / making
        comments, etc.
      </>
    )
  },
  {
    id: 'main-tool',
    source: reddit('PaulJNorris', '1vti23x', 'p67xphu'),
    quote: (
      <>
        I love using <em data-tone="blue">MemryNote</em> and am{' '}
        <strong>close to moving to it as my main tool.</strong>
      </>
    )
  },
  {
    id: 'scanner',
    source: discord('cozyprincess.uwu', '1580067749802147872', '1577160245443297280'),
    quote: (
      <>
        Btw, the scan feature in Mobile in general is <strong>an absolute game changer!</strong>{' '}
        Thank you for adding the feature! I absolutely love it and use it the most so far.
      </>
    )
  },
  {
    id: 'sticky',
    source: discord('cyaneo_', '1568223947512741910'),
    quote: (
      <>
        I have been using <em data-tone="orange">MemryNote</em> for quite a while now and had never
        come across the Sticky feature. Just been trying it out.{' '}
        <strong>Absolutely love it.</strong>
      </>
    )
  },
  {
    id: 'inbox-reminders',
    source: discord('beemuse', '1582900052802936945', '1582900052802936945'),
    quote: (
      <>
        Getting the push notification for <strong>"Remind me to review my inbox" is great,</strong>{' '}
        especially since I forget to check things all the time!
      </>
    )
  },
  {
    id: 'exact-fit',
    source: discord('dedelaglisse', '1580961248139284604'),
    quote: (
      <>
        btw very good work, <strong>exactly what I was looking for</strong>
      </>
    )
  },
  {
    id: 'journal',
    source: discord('sacrzer0', '1569495304678547628'),
    quote: (
      <>
        @Kaan Karaca <strong>loving what you have built!</strong>
      </>
    )
  },
  {
    id: 'calendar-widget',
    source: email,
    quote: (
      <>
        This widget is absolutely perfect!!! <strong>Calendar and tasks in one?!</strong> I hadn't
        even considered that this was possible!
      </>
    )
  },
  {
    id: 'encryption',
    source: email,
    quote: (
      <>
        First off I’m seriously considering the life time plan because for years I’ve been searching
        for{' '}
        <strong>
          a note app that was like Notion and Capacities but has end to end encryption.
        </strong>{' '}
        I also don’t like subscriptions. So far I’m really impressed with it especially since it’s
        only in beta.
      </>
    )
  },
  {
    id: 'beautiful',
    source: email,
    quote: (
      <>
        Let me just say first, <strong>your app is absolutely beautiful.</strong> It makes me want
        to use it and learn the ins and outs.
      </>
    )
  },
  {
    id: 'routine',
    source: email,
    quote: (
      <>
        I’ve been a user for quite a while now actually and{' '}
        <strong>it’s part of my everyday routine!</strong>
      </>
    )
  },
  {
    id: 'university',
    source: email,
    quote: (
      <>
        I mainly use it for my University notes on my laptop, and the format works well to{' '}
        <strong>keep everything organised the way I want.</strong>
      </>
    )
  },
  {
    id: 'open-source',
    source: email,
    quote: (
      <>
        I love <em data-tone="red">Memrynote</em>, thank you so much for the work you've done on
        this and for <strong>keeping it open source!</strong>
      </>
    )
  },
  {
    id: 'resurface',
    source: email,
    quote: (
      <>
        I also love the ability to{' '}
        <strong>remember a note and/or journal entry on any day of my choosing.</strong>
      </>
    )
  },
  {
    id: 'quick-capture',
    source: email,
    quote: (
      <>
        I appreciate the ability to quick capture and{' '}
        <strong>quickly choose where that capture goes.</strong>
      </>
    )
  },
  {
    id: 'whiteboard',
    source: email,
    quote: (
      <>
        The little details like alternate names for notes and the ability add properties is really
        great. <strong>The whiteboard and the drawing abilities are well polished.</strong>
      </>
    )
  },
  {
    id: 'todoist',
    source: email,
    quote: (
      <>
        I also use Todoist for task management but I think the{' '}
        <strong>
          <em data-tone="blue">MemryNote</em> task management works great!
        </strong>
      </>
    )
  },
  {
    id: 'people',
    source: email,
    quote: (
      <>
        Love the update - it makes it so much easier for me to see{' '}
        <strong>which tasks are related to which humans</strong> :) I'm really enjoying the app -
        thank you!
      </>
    )
  },
  {
    id: 'journal-tasks',
    source: email,
    quote: (
      <>
        On a general usage note, I really like the{' '}
        <strong>daily journals and inline task features.</strong>
      </>
    )
  },
  {
    id: 'daily-use',
    source: email,
    quote: (
      <>
        I am really loving your app and <strong>using it more and more.</strong>
      </>
    )
  },
  {
    id: 'solo-developer',
    source: email,
    quote: (
      <>
        First off, I really appreciate that a solo developer like you took the initiative to build{' '}
        <strong>such a thoughtful note-taking app</strong> on your own.
      </>
    )
  },
  {
    id: 'appreciation',
    source: email,
    quote: (
      <>
        This is really an amazing software you are providing and{' '}
        <strong>you are SO appreciated!</strong>
      </>
    )
  },
  {
    id: 'cross-platform',
    source: email,
    quote: (
      <>
        This gap for a <strong>cross-platform noteplan alternative</strong> has been needing someone
        motivated enough to do it right for years. I just really appreciate what you're doing.
      </>
    )
  }
]
