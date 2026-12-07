import { TestBed, ComponentFixture } from '@angular/core/testing';
import { afterEach, beforeEach, vi } from 'vitest';
import { App } from './app';
import { GitMusicApi } from './gitmusic.api';

describe('Guest browsing and primary navigation', () => {
  let fixture: ComponentFixture<App>;
  const user = {id:'user-1',username:'Producer',email:'producer@example.com',profileDescription:'',dateJoined:'2026-12-01'};
  const repository = {id:'repo-public',name:'Public session',visibility:'public',ownerId:user.id,description:'Public project',creationDate:'2026-12-01',activeBranch:'main',revision:0,stagedFiles:[],plugins:[],collaborators:[{userId:user.id,username:user.username,role:'owner',dateAdded:'2026-12-01'}],branches:[{name:'main',latestCommitId:'commit-1',creatorId:user.id,creationDate:'2026-12-01'}],commits:[{id:'commit-1',branch:'main',message:'Initial',authorName:user.username,date:'2026-12-01',previousCommitId:null,secondParentCommitId:null,projectState:[],pluginState:[]}]};
  const track = {id:'track-public',title:'Public mix',artistName:user.username,repositoryId:repository.id,repositoryName:repository.name,sourceCommitId:'commit-1',audioUrl:'/api/tracks/track-public/stream',genre:'Electronic',bpm:120,description:'',publicationDate:'2026-12-01',likes:[],comments:[]};
  const outsideRepo = {...repository, id: 'repo-outside', name: 'Another producer’s session', ownerId: 'another-user',
    collaborators: [{userId:'another-user', username:'Another producer', role:'owner', dateAdded:'2026-12-01'}]};
  const privateRepo = {...repository, id: 'repo-private', name: 'Private session', visibility: 'private'};
  const olderMix = {...track, id:'track-older', title:'Old mix', genre:'Hip hop',
    sourceCommitId:'older-commit', publicationDate:'2026-12-05'};
  const repoWithHistory = {...repository, commits: [...repository.commits, {
    ...repository.commits[0], id:'older-commit', date:'2026-11-29'
  }]};
  const request = vi.fn(async (path:string) => {
    if (path === '/repositories') return {repositories:api.token ? [repoWithHistory, outsideRepo, privateRepo] : [repoWithHistory, outsideRepo]};
    if (path === '/repositories/' + outsideRepo.id) return {repository:outsideRepo};
    if (path === '/repositories/' + repository.id) return {repository};
    if (path === '/tracks') return {tracks:[track, olderMix]};
    if (path === '/auth/login') return {token:'real-server-session',user,message:'Signed in'};
    if (path === '/users/me') return {user};
    return {message:'Saved'};
  });
  const api = {baseUrl:'http://localhost:8000',token:'',request,setToken:(token:string)=>{api.token=token;}};

  beforeEach(async () => {
    localStorage.clear(); api.token=''; request.mockClear();
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('{"status":"ok"}')));
    await TestBed.configureTestingModule({imports:[App],providers:[{provide:GitMusicApi,useValue:api}]}).compileComponents();
    fixture=TestBed.createComponent(App); fixture.detectChanges();
    await vi.waitFor(()=>expect(fixture.componentInstance.busy()).toBe(false));
    await fixture.whenStable(); fixture.detectChanges();
  });
  afterEach(()=>{fixture.destroy();localStorage.clear();vi.unstubAllGlobals();});
  const button = (text:string):HTMLButtonElement => [...fixture.nativeElement.querySelectorAll('button')].find((element:unknown)=>(element as HTMLButtonElement).textContent?.trim()===text) as HTMLButtonElement;

  it('offers guest browsing without creating a user or token and remembers it after reload', async () => {
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).not.toBeNull();
    button('Continue as guest').click(); await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
    expect(fixture.componentInstance.user.authenticated).toBe(false); expect(api.token).toBe('');
    expect(localStorage.getItem('gitmusic_token')).toBeNull();
    expect(localStorage.getItem('gitmusic_guest_mode')).toBe('true');
    fixture.destroy(); fixture=TestBed.createComponent(App); fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.componentInstance.isLoginModalOpen).toBe(false);
    expect(fixture.componentInstance.publishedTracks[0].title).toBe('Public mix');
  });

  it('prompts for protected actions while keeping filters, repository and comment drafts', async () => {
    const app=fixture.componentInstance; app.continueAsGuest();
    app.setTab('repositories'); app.searchQuery='mix'; app.commentDrafts[track.id]='Keep my draft';
    app.submitComment(track.id); await fixture.whenStable();
    expect(app.isLoginModalOpen).toBe(true); expect(app.activeTab).toBe('repositories');
    expect(app.selectedRepo.id).toBe(repository.id); expect(app.searchQuery).toBe('mix');
    expect(app.commentDrafts[track.id]).toBe('Keep my draft');
    expect(request.mock.calls.some(([path])=>path.endsWith('/comments'))).toBe(false);
    app.continueAsGuest(); app.toggleLike(track.id); app.createRepository();
    expect(request.mock.calls.some(([path])=>path.endsWith('/like'))).toBe(false);
    expect(app.user.authenticated).toBe(false);
  });

  it('returns to the same public view after sign-in and places profile at the far-right controls', async () => {
    const app=fixture.componentInstance; app.continueAsGuest(); app.setTab('repositories');
    app.commentDrafts[track.id]='Retain after sign-in'; app.openAuth(false);
    app.loginUsername=user.email; app.loginPassword='TestPassword123!'; app.submitStartupLogin();
    await fixture.whenStable();
    expect(app.user.authenticated).toBe(true); expect(app.activeTab).toBe('repositories');
    expect(app.selectedRepo.id).toBe(repository.id); expect(app.commentDrafts[track.id]).toBe('Retain after sign-in');
    expect(app.isLoginModalOpen).toBe(false); expect(localStorage.getItem('gitmusic_guest_mode')).toBeNull();
    expect(fixture.nativeElement.querySelector('.topbar-right .profile-link')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.primary-nav .profile-link')).toBeNull();
    app.toggleLike(track.id); await fixture.whenStable();
    expect(request.mock.calls.some(([path])=>path.endsWith('/like'))).toBe(true);
  });

  it('reloads public content when returning to guest browsing after logout', async () => {
    const app=fixture.componentInstance;
    app.loginUsername=user.email; app.loginPassword='TestPassword123!'; app.submitStartupLogin();
    await vi.waitFor(()=>expect(app.busy()).toBe(false));
    app.toggleAuth(); await vi.waitFor(()=>expect(app.busy()).toBe(false));
    expect(app.repositories.length).toBe(0);
    request.mockClear(); app.continueAsGuest();
    await vi.waitFor(()=>expect(app.busy()).toBe(false));
    expect(app.publishedTracks[0].title).toBe('Public mix');
    expect(app.repositories[0].id).toBe(repository.id);
    expect(request.mock.calls.some(([path])=>path==='/repositories')).toBe(true);
    expect(app.user.authenticated).toBe(false); expect(api.token).toBe('');
  });

  it('replaces the selected workspace with the creation form and restores it on cancel', async () => {
    const app = fixture.componentInstance;
    app.loginUsername = user.email;
    app.loginPassword = 'TestPassword123!';
    app.submitStartupLogin();
    await vi.waitFor(() => {
      expect(app.busy()).toBe(false);
      expect(app.user.authenticated).toBe(true);
      expect(app.selectedRepo.id).toBe(repository.id);
    });
    button('Repositories').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.repo-main h1').textContent).toContain(repository.name);

    button('New Repository').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.repo-main')).toBeNull();
    expect(fixture.nativeElement.querySelector('#repo-create-title')).not.toBeNull();
    expect(app.selectedRepo.id).toBe(repository.id);

    button('Cancel').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#repo-create-title')).toBeNull();
    expect(fixture.nativeElement.querySelector('.repo-main h1').textContent).toContain(repository.name);
  });

  it('keeps unrelated public repositories in Explore and removes password inputs from the profile', async () => {
    const app = fixture.componentInstance;
    app.loginUsername = user.email;
    app.loginPassword = 'TestPassword123!';
    app.submitStartupLogin();
    await vi.waitFor(() => expect(app.user.authenticated).toBe(true));
    await fixture.whenStable();
    fixture.detectChanges();
    const publicProjects: HTMLElement = fixture.nativeElement.querySelector('[aria-label="Explore feed"]');
    expect(publicProjects.textContent).toContain(outsideRepo.name);
    expect(publicProjects.textContent).not.toContain(privateRepo.name);
    publicProjects.querySelector<HTMLButtonElement>('[aria-label="Open repository ' + outsideRepo.name + '"]')!.click();
    await vi.waitFor(() => expect(app.activeTab).toBe('public-repository'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.repo-main h1').textContent).toContain(outsideRepo.name);
    expect(fixture.nativeElement.querySelector('.repo-sidebar')).toBeNull();

    button('Repositories').click();
    await vi.waitFor(() => expect(app.busy()).toBe(false));
    fixture.detectChanges();
    const sidebar = fixture.nativeElement.querySelector('.repo-sidebar');
    expect(sidebar.textContent).toContain(repository.name);
    expect(sidebar.textContent).toContain(privateRepo.name);
    expect(sidebar.textContent).not.toContain(outsideRepo.name);
    const profile: HTMLButtonElement = fixture.nativeElement.querySelector('.profile-link');
    profile.click();
    fixture.detectChanges();
    expect(button('Sign Out')).toBeDefined();
    expect(fixture.nativeElement.querySelector('input[type="password"]')).toBeNull();
  });

  it('prevents guest profile access and supports Escape/outside-click dismissal of navigation', async () => {
    const app=fixture.componentInstance;
    button('Continue as guest').click(); await fixture.whenStable();
    const toggle:HTMLButtonElement=fixture.nativeElement.querySelector('.nav-toggle'); toggle.click(); fixture.detectChanges(); await fixture.whenStable();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const restoreFocus=vi.spyOn(toggle,'focus');
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); fixture.detectChanges(); await fixture.whenStable();
    expect(toggle.getAttribute('aria-expanded')).toBe('false'); expect(restoreFocus).toHaveBeenCalled();
    toggle.click(); fixture.detectChanges(); await fixture.whenStable(); document.body.click(); await fixture.whenStable();
    expect(app.navigationOpen).toBe(false);
    app.setTab('profile');
    expect(app.activeTab).toBe('explore'); expect(app.authPromptMessage).toContain('profile');
    expect(fixture.nativeElement.querySelector('.topbar-right .header-register')).not.toBeNull();
  });

  it('shows all public projects in Explore and an empty workspace for guests', async () => {
    button('Continue as guest').click();
    fixture.detectChanges();
    const projects = fixture.nativeElement.querySelector('[aria-label="Explore feed"]');
    expect(projects.textContent).toContain(repository.name);
    expect(projects.textContent).toContain(outsideRepo.name);
    expect(projects.textContent).not.toContain(privateRepo.name);
    const cards = [...projects.querySelectorAll('article')] as HTMLElement[];
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toContain('Public mix');
    expect(cards[0].textContent).not.toContain('Old mix');
    expect(cards[0].querySelector('.play-btn')).not.toBeNull();
    expect(cards[1].textContent).toContain('No published audio yet.');
    expect(cards[1].querySelector('.play-btn')).toBeNull();
    expect(button('Open Repository Studio')).toBeUndefined();

    button('Repositories').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.repo-sidebar')).toBeNull();
    expect(fixture.nativeElement.querySelector('.repo-main')).toBeNull();
    expect(button('New Repository')).toBeUndefined();

    button('Browse public repositories').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-label="Explore feed"]')).not.toBeNull();
  });

  it('does not bring back an older published commit when searching or filtering', () => {
    const app = fixture.componentInstance;
    expect(app.genres).toEqual(['All', 'Electronic']);
    app.searchQuery = 'Old mix';
    expect(app.exploreCards).toEqual([]);
    app.searchQuery = '';
    app.selectedGenre = 'Hip hop';
    expect(app.exploreCards).toEqual([]);
  });
});
