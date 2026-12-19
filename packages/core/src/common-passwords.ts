/**
 * Very common passwords and words, roughly in order of frequency (compiled from public
 * breach-frequency lists). Lower-case; used only for local strength estimation.
 */
export const COMMON_PASSWORDS: readonly string[] = `
123456 password 12345678 qwerty 123456789 12345 1234 111111 1234567 dragon 123123 baseball
abc123 football monkey letmein 696969 shadow master 666666 qwertyuiop 123321 mustang
1234567890 michael 654321 superman 1qaz2wsx 7777777 121212 000000 qazwsx 123qwe killer
trustno1 jordan jennifer zxcvbnm asdfgh hunter buster soccer harley batman andrew tigger
sunshine iloveyou 2000 charlie robert thomas hockey ranger daniel starwars klaster 112233
george computer michelle jessica pepper 1111 zxcvbn 555555 11111111 131313 freedom 777777
pass maggie 159753 aaaaaa ginger princess joshua cheese amanda summer love ashley nicole
chelsea biteme matthew access yankees 987654321 dallas austin thunder taylor matrix
minecraft william corvette hello martin heather secret merlin diamond 1234qwer gfhjkm
hammer silver 222222 88888888 anthony justin test bailey q1w2e3r4t5 patrick internet
scooter orange 11111 golfer cookie richard samantha bigdog guitar jackson whatever mickey
chicken sparky snoopy maverick phoenix camaro peanut morgan welcome falcon cowboy ferrari
samsung andrea smokey steelers joseph mercedes dakota arsenal eagles melissa boomer booboo
spider nascar monster tigers yellow xxxxxx 123123123 gateway marina diablo bulldog qwer1234
compaq purple hardcore banana junior hannah 123654 porsche lakers iceman money cowboys 987654
london tennis 999999 ncc1701 coffee scooby 0000 miller boston q1w2e3r4 brandon yamaha
chester mother forever johnny edward 333333 oliver redsox player nikita knight fender
barney midnight please brandy chicago badboy slayer rangers charles angel flower bigdaddy
rabbit wizard jasper enter rachel chris steven winner adidas victoria natasha 1q2w3e4r
jasmine winter prince panties marine ghbdtn fishing cocacola casper james 232323 raiders
888888 marlboro gandalf asdfasdf crystal 87654321 12344321 golden 8675309 vanessa
qwerty123 password1 password123 iloveyou1 admin admin123 root toor letmein1 welcome1
abc12345 1q2w3e 1qaz2wsx3edc zaq12wsx qwe123 asd123 zxc123 qwertyu asdfghjkl zxcvbnm1
passw0rd p@ssw0rd p@ssword pa55word passwort motdepasse contrasena senha parola
changeme default guest user login hello123 sunshine1 princess1 football1 baseball1
monkey1 dragon1 shadow1 master1 superman1 batman1 trustno1 starwars1 freedom1 whatever1
qwertyui 1234abcd abcd1234 a1b2c3d4 a1b2c3 aa123456 123abc abc 1111111 11111111
00000000 12341234 121212121 1234512345 159357 147258369 147258 258456 741852963 963852741
asdf qwer zxcv 1qazxsw2 xsw2zaq1 mnbvcxz poiuytrewq lkjhgfdsa google facebook youtube
twitter instagram linkedin yahoo hotmail outlook microsoft apple iphone android windows
linux ubuntu oracle mysql database server network system secret123 private office
company business manager office123 summer2024 winter2024 spring2024 autumn2024 summer2025
winter2025 summer2026 winter2026 india chennai tamil tamilnadu mumbai delhi bangalore
krishna ganesh murugan lakshmi saibaba omsairam jaihind indian cricket dhoni sachin
virat kohli rajini vijay ajith love123 iloveu iloveyou2 loveyou lovely mylove sweetheart
babygirl baby angel1 beautiful family friends friend blessed jesus christ god lord
hallelujah faith hope peace happy smile sunflower rainbow butterfly kitten puppy tiger
lion eagle wolf bear shark dolphin unicorn pokemon pikachu naruto goku dragonball
hello1 test123 testing temp temp123 qwerty1 qwerty12 asdfgh1 zxcvbn1 abcdef abcdefg
abcdefgh aaaaa aaaaaaaa zzzzzz qqqqqq 1234567a a123456 a12345 q123456 123456a 123456q
password12 password2 passwords mypassword newpassword yourpassword pass123 pass1234
`
  .split(/\s+/)
  .filter((w) => w.length > 0);

/** Common English words often used as password stems. */
export const COMMON_WORDS: readonly string[] = `
love life time world house home money family friend heart light night music happy
dream water fire earth wind star moon sun summer winter spring autumn flower green blue
black white red orange yellow purple pink silver gold diamond crystal magic power secret
hidden shadow ghost angel devil heaven hell king queen prince princess knight dragon
tiger lion wolf eagle hawk falcon horse monkey dog cat bird fish snake bear rabbit mouse
apple banana cherry orange lemon mango chocolate coffee cookie sugar honey candy pizza
football soccer baseball hockey tennis golf cricket basketball player winner champion
master hunter killer rocket soldier warrior ninja pirate zombie monster robot computer
internet google window mother father sister brother daughter son baby lucky freedom
justice liberty victory welcome hello goodbye summer beach ocean river mountain forest
island paradise sunshine rainbow thunder storm lightning snow rain cloud sky space galaxy
planet universe energy spirit soul faith hope peace grace glory trust password letmein
admin login access welcome qwerty dragon monkey shadow
`
  .split(/\s+/)
  .filter((w) => w.length > 0);
