// Playground examples. In the playground everything lives in one file; in a
// real project each declaration goes in its own folder (see "Project structure").
export const examples = {
  'Hello counter': `# The smallest useful Cluub app: state, actions and a view.
page Home at "/"
  state count = 0
  state name = ""

  action add()
    count = count + 1

  action reset()
    count = 0

  view
    if name is empty
      heading "Hello!"
    else
      heading "Hello {name}!"
    input name, placeholder "Your name"
    row
      button "Clicked {count} times", on click add, style primary
      button "Reset", on click reset, style ghost
    if count is at least 5
      text "You really like clicking."
`,

  'Todo app (full stack)': `app TodoApp
  about "Todos with validation, an API and tests"

model Todo
  about "Something to get done"
  title: text, required "Please type a title", max 80
  done: bool = false
  priority: text = "normal", one of ["low", "normal", "high"]

store Todos holds Todo

service TodoService
  about "Business rules for todos"
  uses Todos

  action list() -> list of Todo
    return Todos.all().sortBy(t => t.done)

  action add(title: text, priority: text = "normal") -> Todo
    require title is not empty, "Title is required"
    require title.count >= 3, "Title must be at least 3 characters"
    return Todos.add(Todo(title: title, priority: priority))

  action toggle(id: text) -> Todo
    let todo = Todos.get(id)
    return Todos.update(id, {done: not todo.done})

api TodoApi at "/api/todos"
  about "Todo endpoints"
  uses TodoService
  get list at "/"
    return TodoService.list()
  post add at "/" with title: text, priority: text = "normal"
    return TodoService.add(title, priority)
  post toggle at "/{id}/toggle"
    return TodoService.toggle(id)

component TodoItem
  takes todo: Todo, onToggle: action
  view
    card
      row
        checkbox todo.done, on change onToggle(todo.id)
        text todo.title
        badge todo.priority

page Home at "/"
  about "The todo list"
  uses TodoApi
  state draft = ""
  state priority = "normal"
  state todos = []

  when loaded
    todos = TodoApi.list()

  action addTodo()
    TodoApi.add(title: draft, priority: priority)
    draft = ""
    todos = TodoApi.list()

  action toggle(id: text)
    TodoApi.toggle(id)
    todos = TodoApi.list()

  view
    heading "My todos"
    row
      input draft, placeholder "What needs doing?", on enter addTodo
      select priority, options ["low", "normal", "high"]
      button "Add", on click addTodo, style primary
    for todo in todos
      TodoItem todo: todo, onToggle: toggle
    if todos is empty
      text "Nothing yet. Try adding \\"ab\\" to see validation."

test "a user can add a todo"
  render Home
  type "Buy milk" into "What needs doing?"
  click "Add"
  expect screen has "Buy milk"
`,

  'AI assistant': `# In the playground the AI is simulated. In a real project
# set ANTHROPIC_API_KEY (or OpenAI, Gemini, Ollama) in .env.
model Idea
  title: text, required
  pitch: text
  audience: text

service IdeaService
  about "Turns a topic into a product idea with AI"

  action brainstorm(topic: text) -> Idea
    require topic is not empty, "Give me a topic first"
    return ask ai "Invent a product idea about {topic}" as Idea

  action category(text: text) -> text
    return ask ai "Classify: {text}" as one of ["bug", "feature", "question"]

api IdeaApi at "/api/ideas"
  uses IdeaService
  post brainstorm at "/" with topic: text
    return IdeaService.brainstorm(topic)

page Home at "/"
  uses IdeaApi
  state topic = ""
  state idea = nothing

  action go()
    idea = IdeaApi.brainstorm(topic: topic)

  view
    heading "Idea machine"
    row
      input topic, placeholder "A topic, e.g. gardening", on enter go
      button "Brainstorm", on click go, style primary
    if idea is not nothing
      card
        subheading idea.title
        text idea.pitch
        badge idea.audience
`,

  'Streaming AI and tools': `# In the playground the AI is simulated: replies arrive word by word, like a real stream.
model Order
  item: text, required
  status: text = "open"

store Orders holds Order
  seed
    Order(item: "Green tea")

service OrderService
  uses Orders
  action find(id: text) -> Order
    about "Look up one order by its id"
    return Orders.get(id)

service ChatService
  uses OrderService
  action reply(question: text) -> text
    return stream ai "Answer briefly: {question}"
  action support(message: text) -> text
    return ask ai "Help the customer: {message}" with tools OrderService.find

api ChatApi at "/api/chat"
  uses ChatService
  post reply at "/" with question: text
    return ChatService.reply(question)
  post support at "/support" with message: text
    return ChatService.support(message)

page Chat at "/"
  uses ChatApi
  state question = "Where is my order 1?"
  state answer = ""
  state help = ""
  action ask()
    stream ChatApi.reply(question) into answer
  action support()
    help = ChatApi.support(question)
  view
    heading "Ask the AI"
    field question, label "Question"
    row
      button "Stream an answer", on click ask, style primary
      button "Ask support (may look up orders)", on click support
    if answer is not empty
      card
        text answer
    if help is not empty
      card
        text help

test "the answer streams into the page"
  render Chat
  click "Stream an answer"
  expect screen has "AI reply to"
`,

  'Team board (everything)': `# A team task board that uses most of Cluub. Sign up on the first screen to see the board.
# In a real project each declaration lives in its own folder: cluub new my-board --template showcase
app TeamBoard
  about "A team task board that shows most of Cluub in one small app"
  port 3000
  ai "claude"
  theme "Brand"
  aiLimit "30 per hour"
  rateLimit "300 per minute"

theme Brand
  about "The board's own colours"
  primary "#7c3aed"
  radius "12px"

theme Night
  about "A dark theme people can switch to"
  mode "dark"
  background "#0b1020"
  surface "#111827"
  text "#e5e7eb"
  primary "#a78bfa"

model Account
  about "A member of the team"
  email: email, required
  name: text, required
  passwordHash: text
  role: text = "member"

model Plan
  about "What the AI suggests doing next with a task"
  next: text, required
  risk: text, one of ["low", "medium", "high"]

model Task
  about "One piece of work on the board"
  title: text, required "Give the task a title", max 80
  status: text = "todo", one of ["todo", "doing", "done"]
  priority: number = 2, min 1, max 3
  owner: text

store Accounts holds Account saved in "storage/accounts.json"
  about "Team members and their password hashes"
  unique on email

store Tasks holds Task saved in "storage/tasks.json"
  about "The tasks on the board"
  index on status
  seed
    Task(title: "Write the launch post", status: "doing", priority: 1, owner: "ada@example.com")
    Task(title: "Fix the login bug", priority: 1)
    Task(title: "Plan the team lunch", status: "done", priority: 3)

service AuthService
  about "Accounts, passwords and sign-in"
  uses Accounts

  action register(email: email, name: text, password: text) -> Account
    about "Create an account and sign it in"
    require password.count >= 8, "Use at least 8 characters for the password"
    let account = Accounts.add(Account(email: email, name: name, passwordHash: hashPassword(password)))
    sign in account
    return account

  action login(email: email, password: text) -> text
    about "Sign in with email and password"
    let found = Accounts.where(a => a.email is email).first
    require found is not nothing and checkPassword(password, found.passwordHash), "Wrong email or password"
    sign in found
    return found.name

  action me() -> text
    about "Who is signed in"
    require user is not nothing, "Please sign in"
    return user.id

service TaskService
  about "The rules of the board"
  uses Tasks

  action board(status: text = "", page: number = 0) -> list of Task
    about "One page of tasks, most urgent first, optionally of one status"
    if status is empty
      return Tasks.list(sortBy: t => t.priority, skip: page * 10, take: 10)
    return Tasks.list(where: t => t.status is status, sortBy: t => t.priority, skip: page * 10, take: 10)

  action add(title: text, priority: number = 2) -> Task
    about "Add a task owned by the signed-in member"
    require user is not nothing, "Please sign in"
    return Tasks.add(Task(title: title, priority: priority, owner: user.id))

  action move(id: text, status: text) -> Task
    about "Move a task to another column"
    return Tasks.update(id, {status: status})

  action finishAll() -> number
    about "Mark every task in progress as done, all or nothing"
    let doing = Tasks.where(t => t.status is "doing")
    transaction
      for t in doing
        Tasks.update(t.id, {status: "done"})
    return doing.count

  action counts() -> list of any
    about "How many tasks are in each column, for the chart"
    return [{label: "To do", value: Tasks.where(t => t.status is "todo").count}, {label: "Doing", value: Tasks.where(t => t.status is "doing").count}, {label: "Done", value: Tasks.where(t => t.status is "done").count}]

  action advise(title: text) -> Plan
    about "Ask the AI for the next step, as a checked Plan"
    return ask ai "Suggest the next step for this task and how risky it is: {title}" -> Plan

api AuthApi at "/api/auth"
  about "Register, sign in and sign out"
  uses AuthService

  post register at "/register" with email: email, name: text, password: text
    return AuthService.register(email, name, password).name

  post login at "/login" with email: email, password: text
    return AuthService.login(email, password)

  post logout at "/logout"
    sign out

  get me at "/me" for signed in
    return AuthService.me()

api TaskApi at "/api/tasks" for signed in
  about "The board, for signed-in members"
  uses TaskService

  get board at "/" with status: text = "", page: number = 0
    return TaskService.board(status, page)

  post add at "/" with title: text, priority: number = 2
    return TaskService.add(title, priority)

  put move at "/{id}" with status: text
    return TaskService.move(id, status)

  post finishAll at "/finish"
    return TaskService.finishAll()

  get counts at "/counts"
    return TaskService.counts()

  post advise at "/advise" with title: text
    return TaskService.advise(title)

layout Main
  about "Navigation shared by every page"
  view
    header
      nav
        link "Board" to "/"
        link "Settings" to "/settings"
    slot

component TaskCard
  about "One task, with details that open and close and a place for buttons"
  takes task: Task
  state open = false
  action toggle()
    open = not open
  css """
    .title { font-weight: 600 }
    .meta { color: var(--muted) }
    """
  view
    card
      row
        text task.title, class "title grow"
        badge task.status
        button "Details", on click toggle, style ghost
      if open
        text "Priority {task.priority}", class "meta"
        slot
      footer
        slot actions

page Appearance at "/settings/appearance" inside Settings
  about "Switch between the brand and the night theme"
  title "Appearance"
  action night()
    about "Use the dark theme"
    use theme "Night"
  action brand()
    about "Use the brand theme"
    use theme "Brand"
  view
    text "Theme: {currentTheme}"
    row
      button "Night", on click night
      button "Brand", on click brand

page Board at "/" for signed in else go to "/login"
  about "The team board: tasks, a table, a chart and AI advice"
  title "Board"
  layout Main
  uses TaskApi
  state tasks = []
  state counts = []
  state status = query.status or ""
  state statuses = ["todo", "doing", "done"]
  state adding = false
  state draft = {title: "", priority: 2}
  state advice = ""

  when loaded
    tasks = TaskApi.board(status, 0)
    counts = TaskApi.counts()

  when "Tasks" changes
    tasks = TaskApi.board(status, 0)
    counts = TaskApi.counts()

  action filter()
    about "Show one column; the address keeps the filter"
    go to "/?status={status}"

  action open()
    about "Open the new task form"
    adding = true

  action add()
    about "Add the task from the form"
    TaskApi.add(draft.title, draft.priority)
    adding = false
    draft = {title: "", priority: 2}

  action start(id: text)
    about "Move a task to Doing"
    TaskApi.move(id, "doing")

  action finishAll()
    about "Finish everything in progress"
    TaskApi.finishAll()

  action advise(title: text)
    about "Ask the AI what to do next"
    let plan = TaskApi.advise(title)
    advice = "{plan.next} (risk: {plan.risk})"

  view
    row
      heading "Team board", class "grow"
      menu "Actions"
        button "New task", on click open
        button "Finish everything in progress", on click finishAll
    if advice is not empty
      text advice, class "text-muted"
    tabs
      tab "Tasks"
        row
          combobox status, options statuses, label "Status"
          button "Filter", on click filter
        for t in tasks
          TaskCard task: t
            text "Owner: {t.owner}"
            slot actions
              row
                button "Start", on click start(t.id)
                button "Ask AI", on click advise(t.title)
      tab "Table"
        table tasks, columns ["title", "status", "priority"], pageSize 5, search, label "All tasks"
      tab "Chart"
        chart counts, type "donut", label "Tasks by status"
    modal adding, label "New task"
      fields draft, type Task, columns ["title", "priority"]
      button "Add", on click add, style primary

page Login at "/login"
  about "Sign in or create an account"
  title "Sign in"
  uses AuthApi
  state email = ""
  state name = ""
  state password = ""
  action signIn()
    about "Sign in and open the board"
    AuthApi.login(email, password)
    go to "/"
  action register()
    about "Create an account and open the board"
    AuthApi.register(email, name, password)
    go to "/"
  view
    heading "Sign in"
    field email, label "Email", type "email"
    field password, label "Password", type "password"
    button "Sign in", on click signIn, style primary
    subheading "New here?"
    field name, label "Your name"
    button "Create account", on click register

page Profile at "/settings/profile" inside Settings
  about "Who is signed in"
  title "Profile"
  uses AuthApi
  state me = ""
  when loaded
    me = AuthApi.me()
  action signOut()
    about "Sign out and go to the sign-in page"
    AuthApi.logout()
    go to "/login"
  view
    text "Signed in as member {me}"
    button "Sign out", on click signOut

page Settings at "/settings" for signed in else go to "/login"
  about "Settings, with a page for the profile and one for the theme"
  title "Settings"
  layout Main
  view
    heading "Settings"
    row
      link "Profile" to "/settings/profile"
      link "Appearance" to "/settings/appearance"
    slot

test "members see the seeded board, most urgent first"
  AuthService.register("ada@example.com", "Ada", "correct horse")
  let all = TaskService.board("", 0)
  expect all.count is 3
  expect all.first.priority is 1
  expect TaskService.board("done", 0).count is 1

test "new tasks belong to whoever is signed in"
  let ada = AuthService.register("ada@example.com", "Ada", "correct horse")
  let t = TaskService.add("Ship it", 1)
  expect t.owner is ada.id
  expect TaskService.add("", 1) fails with "title"

test "finishing everything in progress is all or nothing"
  expect TaskService.finishAll() is 1
  expect TaskService.board("doing", 0).count is 0

test "passwords and unique emails"
  AuthService.register("bob@example.com", "Bob", "long enough")
  expect AuthService.register("bob@example.com", "Bob", "long enough") fails with "already exists"
  expect AuthService.login("bob@example.com", "wrong one") fails with "Wrong email or password"
  expect AuthService.login("bob@example.com", "long enough") is "Bob"

test "the AI gives a checked plan"
  let plan = TaskService.advise("Fix the login bug")
  expect plan.risk is one of ["low", "medium", "high"]

test "visitors are sent to sign in"
  render Board
  expect screen has "Sign in"

test "the board after signing in"
  AuthService.register("ada@example.com", "Ada", "correct horse")
  render Board
  expect screen has "Write the launch post"
  click "Chart"
  expect screen has "Doing: 1"
  click "Actions"
  click "New task"
  expect screen has "New task"

test "settings pages and themes"
  AuthService.register("ada@example.com", "Ada", "correct horse")
  go to "/settings/appearance"
  expect screen has "Theme: Brand"
  click "Night"
  expect screen has "Theme: Night"
  click "Profile"
  expect screen has "Signed in as member"
`,

  'See an error': `# This example has 3 DELIBERATE mistakes, so you can see how Cluub
# explains problems. Open the Problems tab, click an error to jump
# to its line, and fix it using the hint:
#   1. "heding" is misspelled on purpose (it should be "heading")
#   2. The page reads the store directly (pages must go through an api)
#   3. "itme" is misspelled on purpose (it should be "item")
model Product
  name: text, required
  price: number, min 0

store Products holds Product

page Shop at "/"
  state items = []

  when loaded
    items = Products.all()

  view
    heding "Shop"
    for item in items
      text itme.name
`,
};
