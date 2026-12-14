import { SearchPage, searchMetadata, type SearchParams } from "@/components/pages/SearchPage";

type Props = { searchParams: SearchParams };

export function generateMetadata({ searchParams }: Props) {
  return searchMetadata("bs", searchParams);
}

export default function Page({ searchParams }: Props) {
  return <SearchPage searchParams={searchParams} locale="bs" />;
}
